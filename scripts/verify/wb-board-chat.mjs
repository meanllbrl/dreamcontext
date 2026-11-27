#!/usr/bin/env node
/**
 * The board chats (task tahtada-ajanla-calisma, criteria 1-9 and 11): the bottom writing box
 * (`board-composer`) sends a Quick request into a small chat card pinned at its spot, or hands a
 * Super request to the Super's own window with a purple dot on the spot.
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-board-chat.mjs        (needs a fresh build)
 *
 * The BUILT app (openApp build:true: the chat sockets the Super needs are not proxied by Vite) on
 * a scratch vault, real Chromium. `claude` is scripts/verify/fixtures/fake-claude-board-chat.mjs:
 * a quick edit is answered by fake-claude-quick.mjs ("yavaş" = 20 s, "kaç görev" = not a board
 * change) and its message logged (the follow-up's thread); a chat is the scripted stand-in of
 * super-dock.mjs, recording the frames the Super receives. Every state is screenshotted at 390x844
 * and 1440x900, light and dark (emulated colour scheme). Collect, don't fail fast: every check
 * prints ✓/✗; exit 0 iff all pass and the page logged no console error.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE = join(REPO, 'scripts', 'verify', 'fixtures', 'fake-claude-board-chat.mjs');
const CLI = join(REPO, 'dist', 'index.js');

const app = await openApp({ suite: 'wb-board-chat', build: true, claude: FAKE });
const results = [];
const ok = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass });
  process.stdout.write(`${pass ? '✓' : '✗'} ${name}${detail ? ` (${String(detail).slice(0, 400)})` : ''}\n`);
  return !!pass;
};

// The Super on (its settings, as super-dock.mjs writes them).
writeFileSync(join(app.home, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
  enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
  chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
}, null, 2)}\n`);

// ── two scratch boards ──
const env = { ...process.env, HOME: app.home, DREAMCONTEXT_DESKTOP: '1' };
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: app.proj, env, encoding: 'utf-8' });
const H = { 'content-type': 'application/json', 'x-dreamcontext-vault': 'proj' };
const makeBoard = async (name, items) => {
  const { slug } = await fetch(`${app.base}/api/whiteboards`, { method: 'POST', headers: H, body: JSON.stringify({ name }) }).then((r) => r.json());
  writeFileSync(join(app.proj, `${slug}.json`), JSON.stringify({ elements: [{ type: 'row', gap: 40, items }] }));
  const drew = dc('whiteboard', 'draw', slug, '--spec', `${slug}.json`, '--at', '0,0');
  ok(`the scratch board "${name}" is drawn`, drew.status === 0, (drew.stderr || '').slice(0, 200));
  return slug;
};
const A = await makeBoard('Sunum düzenleri', [
  { type: 'card', text: 'Seçenek C', color: 'blue', w: 200, h: 110 },
  { type: 'card', text: 'Seçenek D', color: 'purple', w: 200, h: 110 },
]);
const B = await makeBoard('Yol haritası', [{ type: 'card', text: 'Faz 1', color: 'green', w: 200, h: 110 }]);
const SLUGS = { 'Sunum düzenleri': A, 'Yol haritası': B };
const BOARD_FILE = join(app.proj, '_dream_context', 'whiteboards', A, `${A}.excalidraw.md`);
const boardBytes = () => readFileSync(BOARD_FILE, 'utf-8');
const readNd = (p) => { try { return readFileSync(p, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const quickMessages = () => readNd(join(app.home, 'quick-messages.ndjson'));
const superFrames = () => readNd(join(app.home, 'frames.ndjson')).filter((f) => f.role === 'super');
const reports = () => readNd(join(app.home, 'reports.ndjson'));
const apiCards = async () => (await fetch(`${app.base}/api/board-chats`, { headers: H }).then((r) => r.json()).catch(() => ({ cards: [] }))).cards ?? [];

// ── reading and driving the canvas ──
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
        elements: a.scene.getNonDeletedElements().map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height, fill: e.backgroundColor, text: e.text ?? null })),
      };
    }
  }
  return null;
});
const until = async (fn, ms = 10_000, step = 60) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, step)); }
  return false;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const screen = (s, x, y) => ({ x: s.left + (x + s.scrollX) * s.zoom, y: s.top + (y + s.scrollY) * s.zoom });
const toScene = (s, x, y) => ({ x: (x - s.left) / s.zoom - s.scrollX, y: (y - s.top) / s.zoom - s.scrollY });
const meets = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const overlaps = (a, b) => !!a && !!b && !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
const apples = (s) => s.elements.filter((e) => e.type === 'ellipse' && e.fill === '#ff6b6b').length;

/** An empty screen rect inside the canvas: clear of every element, the box, every card and pill. */
const emptySpot = async (page, w, h) => {
  const s = await sceneOf(page);
  const boxes = s.elements.map((e) => { const a = screen(s, e.x, e.y); return { x: a.x - 12, y: a.y - 12, w: e.w * s.zoom + 24, h: e.h * s.zoom + 24 }; });
  const overlays = [];
  for (const sel of ['[data-testid="board-composer"]', '[data-testid="board-chat-card"]', '[data-testid="board-chat-pill"]', '[data-testid="board-chat-waiting"]', '[data-testid="super-dock"]']) {
    for (const b of await page.locator(sel).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }))) {
      // A card needs room on its spot's right: keep new regions well clear of every overlay.
      boxes.push({ x: b.x - 40, y: b.y - 40, w: b.w + 80, h: b.h + 80 });
      if (sel !== '[data-testid="board-composer"]' && sel !== '[data-testid="super-dock"]') overlays.push({ x: b.x - 8, y: b.y - 8, w: b.w + 16, h: b.h + 16 });
    }
  }
  const bare = (r) => page.evaluate(({ x, y, w, h }) => {
    for (const fx of [0.02, 0.5, 0.98]) for (const fy of [0.02, 0.5, 0.98]) {
      const el = document.elementFromPoint(x + w * fx, y + h * fy);
      if (!el || el.tagName !== 'CANVAS') return false;
    }
    return true;
  }, r);
  for (let y = s.top + 90; y + h < s.top + s.height - 20; y += 20) {
    for (let x = s.left + 20; x + w < s.left + s.width - 20; x += 20) {
      const r = { x, y, w, h };
      // The card that opens at this area's top-right corner (340 px wide, right of the spot, or
      // flipped left) must not land on another card's pill: see the layering note in the report.
      const right = { x: r.x + r.w + 12, y: r.y - 12, w: 340, h: 380 };
      const left = { x: r.x + r.w - 12 - 340, y: r.y - 12, w: 340, h: 380 };
      const cardBox = right.x + right.w <= s.left + s.width - 12 ? right : left;
      if (!boxes.some((b) => meets(r, b)) && !overlays.some((b) => meets(cardBox, b)) && await bare(r)) return r;
    }
  }
  return null;
};
const drag = async (page, r) => {
  await page.mouse.move(r.x, r.y);
  await page.mouse.down();
  await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2, { steps: 6 });
  await page.mouse.move(r.x + r.w, r.y + r.h, { steps: 6 });
  await page.mouse.up();
};

const composer = (page) => page.locator('[data-testid="board-composer"]');
const boxInput = (page) => composer(page).locator('textarea').first();
const cards = (page) => page.locator('[data-testid="board-chat-card"]');
const pills = (page) => page.locator('[data-testid="board-chat-pill"]');
/** Pointers on the view's edge: a card or pill whose spot is out of view (criterion 4). */
const pointers = (page) => page.locator('[data-testid="board-chat-pointer"]');
/** Every chat this board shows: open cards, pills and the edge pointers of those out of view. */
const shown = async (page) => (await cards(page).count()) + (await pills(page).count()) + (await pointers(page).count());
const dockPill = (page) => page.locator('[data-testid="super-dock"] [data-testid="super-dock-pill"]');
const dockWin = (page) => page.locator('[data-testid="super-dock-window"]');
/** Empty the box the way his hand does (select all, Delete): the chips of an earlier step go, and
 *  with them their elements' selection. Call it BEFORE selecting what the next step is about. */
const clearBox = async (page) => {
  const input = page.locator('[data-testid="board-composer"] textarea').first();
  if (!(await input.count())) return;
  await input.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(120);
};
/** Type at the end of the draft, as a hand does: fill() would replace the whole draft and wipe
 *  the chips' tokens in it (a chip whose token goes unselects its element). */
const typeAtEnd = async (page, input, words) => {
  await input.evaluate((el) => { el.focus(); const n = el.value.length; el.setSelectionRange(n, n); });
  await page.keyboard.type(words);
};
const ask = async (page, words) => {
  const input = boxInput(page);
  await press(input, 'the writing box takes its click');
  await typeAtEnd(page, input, words);
  await input.press('Enter');
};
const setMode = async (page, m) => {
  if ((await composer(page).getAttribute('data-mode')) === m) return true;
  await page.getByTestId('board-mode-trigger').click();
  await page.getByTestId(`board-mode-${m}`).click();
  return until(async () => (await composer(page).getAttribute('data-mode')) === m, 3000);
};
/** Every card on this board settled (no running turn, no waiting pill, no queue row). */
const allSettled = (page, ms = 45_000) => until(async () => (await page.locator('[data-testid="board-chat-card"][data-state="running"], [data-testid="board-chat-pill"][data-state="running"], [data-testid="board-chat-waiting"], [data-testid="board-queue"]').count()) === 0, ms, 150);
const regionThenAsk = async (page, w, words) => {
  await page.keyboard.press('Escape');
  const rw = w.width < 600 ? 110 : 200;
  const rh = w.width < 600 ? 80 : 140;
  let spot = await emptySpot(page, rw, rh);
  if (!spot && (await cards(page).count()) > 0) {
    // The owner's own move when the open card leaves no room (always on a phone): fold it.
    await cards(page).locator('.wbc-min').first().click().catch(() => {});
    await page.waitForTimeout(300);
    spot = await emptySpot(page, rw, rh);
  }
  for (let i = 0; !spot && i < 3; i += 1) {
    await setView(page, { dx: -Math.round(w.width * 0.6), dy: 0 });
    await page.waitForTimeout(400);
    spot = await emptySpot(page, rw, rh);
  }
  if (!spot) { ok(`${w.name}: an empty spot for "${words}"`, false, 'no room on the board'); return null; }
  await drag(page, spot);
  await until(async () => (await page.locator('[data-testid="board-region"]').count()) === 1, 3000);
  await ask(page, words);
  return spot;
};
/** Click, or record a ✗ (the next steps still run): collect, don't fail fast. */
const press = async (loc, label) => {
  try { await loc.click({ timeout: 5000 }); return true; } catch (err) { ok(label, false, String(err?.message ?? err).split('\n').find((l) => /intercepts|Timeout/.test(l)) ?? ''); return false; }
};
/** The open card's tick takes its own click (no pill or other overlay painted over the card). */
const headClear = async (page, tag) => {
  if ((await cards(page).count()) === 0) return;
  const r = await page.locator('[data-testid="board-chat-card"] [data-testid="board-chat-tick"], [data-testid="board-chat-card"] .wbc-min').evaluateAll((els) => els.map((el) => {
    const b = el.getBoundingClientRect();
    const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return at === el || el.contains(at) ? 'ok' : `${at?.tagName}.${String(at?.className).slice(0, 40)} ${at?.closest('[data-testid]')?.getAttribute('data-testid') ?? ''}`;
  }).filter((v) => v !== 'ok').join('; ') || 'ok').catch((e) => String(e));
  ok(`${tag}: the open card's tick and fold are not covered (no pill painted over the open card)`, r === 'ok', r);
};
/** Pan by (dx, dy) screen px and/or set the zoom, through Excalidraw's own state. */
const setView = (page, { dx = 0, dy = 0, zoom = null }) => page.evaluate(({ dx, dy, zoom }) => {
  const root = document.querySelector('.wbp-canvas .excalidraw');
  const key = root && Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? root[key] : null; f; f = f.return) {
    const a = f.stateNode;
    if (a?.scene && a.state?.zoom) {
      const z = a.state.zoom.value;
      a.setState({ scrollX: a.state.scrollX + dx / z, scrollY: a.state.scrollY + dy / z, ...(zoom ? { zoom: { value: zoom } } : {}) });
      return true;
    }
  }
  return false;
}, { dx, dy, zoom });
const spotCentre = (page) => page.locator('[data-testid="board-chat-card"] .wbc-spot').first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });

/** Reach the Whiteboards page (rail, or More on a phone), then the named board. */
async function openBoard(page, name, minEls) {
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  if ((await page.locator('.wbp-editor').count()) === 0) {
    // The shell's top tabs (ns-tab-*), else its rail, else the More menu.
    const tab = page.getByTestId('ns-tab-whiteboards').first();
    const rail = page.getByTestId('ns-rail-whiteboards').first();
    if (await until(() => tab.isVisible(), 5000)) await tab.click();
    else if (await rail.isVisible().catch(() => false)) await rail.click();
    else {
      await page.getByTestId('ns-rail-more').first().click();
      await page.getByTestId('ns-more-whiteboards').first().click();
    }
    await page.waitForTimeout(700);
  }
  const loaded = async () => {
    const s = await sceneOf(page);
    return (s?.elements.length ?? 0) >= minEls && s.elements.some((e) => (e.text ?? '').includes(name === 'Yol haritası' ? 'Faz 1' : 'Seçenek'));
  };
  if (!(await until(loaded, 2500))) {
    const toggle = page.locator('.wbp-explorer-toggle').first();
    if ((await page.locator('.wbx').count()) === 0 && await toggle.isVisible().catch(() => false)) await toggle.click();
    const row = page.locator('.wbx .wbx-row-open', { hasText: name }).first();
    if (await until(() => row.isVisible(), 3000)) await row.click();
    else {
      // No board list on this screen (the phone): the board's URL hash, as a reload lands on it.
      await page.evaluate((slug) => { window.location.hash = `#wb=${slug}`; }, SLUGS[name]);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByTestId('ns-tab-whiteboards').first().click({ timeout: 10_000 }).catch(() => {});
    }
    await until(loaded, 15_000);
    // On a phone the list may stay over the canvas: fold it.
    if (await page.locator('.wbx').isVisible().catch(() => false) && (page.viewportSize()?.width ?? 1440) < 600) {
      await page.locator('.wbx-head button[aria-label="Hide the board list"], .wbx-head button[aria-label="Board listesini gizle"]').first().click().catch(() => {});
    }
  }
  return until(async () => (await composer(page).count()) === 1, 15_000);
}

let shotN = 0;
const shotPair = async (page, w, name) => {
  const n = String(++shotN).padStart(2, '0');
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    const file = join(app.shots, `${n}-${w.name}-${name}-${scheme}.png`);
    await page.screenshot({ path: file });
    app.taken.push(file);
  }
  await page.emulateMedia({ colorScheme: 'light' });
};

/** The corner pill on a ready board: drawn, lifted for the board, clear of the box (criterion 8). */
async function pillChecks(page, tag) {
  const drawn = await until(async () => (await dockPill(page).count()) === 1 && await dockPill(page).isVisible(), 8000);
  const lift = await page.locator('[data-testid="super-dock"]').getAttribute('data-lift').catch(() => null);
  const pb = await dockPill(page).boundingBox().catch(() => null);
  const fb = await composer(page).boundingBox().catch(() => null);
  ok(`${tag}: the corner pill is drawn, data-lift=board, clear of the box (criterion 8)`, drawn && lift === 'board' && !!pb && !!fb && !overlaps(pb, fb), JSON.stringify({ lift, pb, fb }));
}

// ── the Super, handed one chat (as whiteboard-super-field.mjs does), once ──
let handedOver = false;
await app.look('/?vault=proj', async (page, w) => {
  // At 1440 (the phone's context comes first and does nothing: its bottom bar has no chat rail).
  if (handedOver || w.name !== 'desktop') return;
  handedOver = true;
  try { await handover(page); } catch (err) {
    ok('the hand-over ran', false, String(err?.message ?? err).split('\n')[0]);
    await page.screenshot({ path: join(app.shots, 'zz-handover-threw.png') }).catch(() => {});
  }
}, { name: 'handover' });

async function handover(page) {
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(120); }
  const railChat = page.locator('[data-testid="ns-tab-chat"], [data-testid="ns-rail-chat"]').first();
  if (!(await until(() => railChat.isVisible(), 15_000))) {
    const file = join(app.shots, 'zz-handover-no-rail.png');
    await page.screenshot({ path: file });
    process.stdout.write(`no ns-rail-chat (screenshot ${file}); testids: ${(await page.evaluate(() => [...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid).slice(0, 40).join(',')))}\n`);
  } else await railChat.click();
  await page.waitForTimeout(700);
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(async () => (await page.locator('.chat-cmp-input:visible').count()) > 0, 20_000);
  await page.locator('.chat-cmp-input:visible').first().fill('hello');
  await page.keyboard.press('Enter');
  await until(async () => readNd(join(app.home, 'frames.ndjson')).some((f) => f.role === 'child'), 30_000);
  await page.waitForTimeout(1200);
  if (await page.getByTestId('drawer-super-row').first().isVisible().catch(() => false)) await page.getByTestId('drawer-super-row').first().click();
  else await page.locator('[data-testid="super-handover-btn"]:visible').first().click().catch(() => {});
  ok('the Super agent took the hand-over', await until(async () => reports().some((r) => r.kind === 'handover'), 60_000));
}

async function flow(page, w) {
  const tag = w.name;
  const phone = w.width < 600;
  // A clean board: the other width's cards are closed on the server first.
  for (const c of await apiCards()) await fetch(`${app.base}/api/board-chats/${c.id}`, { method: 'DELETE', headers: H });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.emulateMedia({ colorScheme: 'light' });
  ok(`${tag}: the board and its writing box are open`, await openBoard(page, 'Sunum düzenleri', 4));
  ok(`${tag}: Quick mode`, await setMode(page, 'quick'));
  await until(async () => !!(await sceneOf(page)), 10_000);

  // ── (a) criterion 1: a Quick send opens a card at the spot; the box stays empty and free ──
  const appleBefore = apples(await sceneOf(page));
  const spot1 = await regionThenAsk(page, w, 'Buraya bir elma ekle');
  ok(`${tag}: an empty spot for a region`, !!spot1);
  const opened = await until(async () => (await cards(page).count()) === 1, 4000, 30);
  ok(`${tag}: a Quick send opens one card (criterion 1)`, opened);
  const sc = await spotCentre(page).catch(() => null);
  ok(`${tag}: the card's spot is the area's top-right corner`, !!sc && !!spot1 && Math.abs(sc.x - (spot1.x + spot1.w)) <= 6 && Math.abs(sc.y - spot1.y) <= 6, JSON.stringify({ sc, spot1 }));
  ok(`${tag}: the box is empty and editable after the send`, (await boxInput(page).inputValue()) === '' && await boxInput(page).isEditable());
  await shotPair(page, w, 'a-card-opened');
  // The next request at once (it lands in the box's queue or starts: never refused).
  await ask(page, 'Bu hafta kaç görev kapattık?');
  ok(`${tag}: the box takes the next request at once and empties again`, (await boxInput(page).inputValue()) === '');
  await allSettled(page);
  ok(`${tag}: the second request opened its own card; one card open, the other a pill (criterion 5)`,
    await until(async () => (await cards(page).count()) === 1 && (await pills(page).count()) === 1, 10_000), `${await cards(page).count()} cards, ${await pills(page).count()} pills`);
  // ── (b) criterion 2: notBoard says so in the card ──
  const nb = cards(page).locator('[data-testid="board-chat-done"][data-note="notBoard"]');
  ok(`${tag}: "kaç görev" says in the card it is not a board change`, (await nb.count()) === 1 && /tahta|board/i.test(await nb.innerText()), await nb.innerText().catch(() => ''));
  ok(`${tag}: …with Ask Super offered`, (await cards(page).locator('[data-testid="board-quick-ask-super"]').count()) === 1);
  await shotPair(page, w, 'b-notboard-and-pill');
  // The apple's card from its pill: result, Undo, Ask Super.
  await press(pills(page).first().locator('.wbc-pill-open'), `${tag}: the pill opens its card`);
  await until(async () => (await cards(page).locator('[data-testid="board-quick-undo"]').count()) === 1, 4000);
  const done = cards(page).locator('[data-testid="board-chat-done"][data-note="done"]');
  ok(`${tag}: the apple card shows ask, result, Undo and Ask Super (criterion 2)`,
    (await done.count()) === 1 && (await cards(page).locator('.wbc-ask').first().innerText()).includes('elma')
      && (await cards(page).locator('[data-testid="board-quick-ask-super"]').count()) === 1, await done.innerText().catch(() => ''));
  ok(`${tag}: the apple landed on the canvas`, apples(await sceneOf(page)) > appleBefore);
  await shotPair(page, w, 'b-done-undo');
  await sleep(2000);
  await press(cards(page).locator('[data-testid="board-quick-undo"]'), `${tag}: Undo is clickable`);
  ok(`${tag}: Undo takes the apple off and the card says undone`, await until(async () => (await cards(page).locator('[data-note="undone"]').count()) === 1 && apples(await sceneOf(page)) === appleBefore, 10_000));

  // ── (b) the running line with elapsed seconds and Stop; stopped ──
  const frozen = boardBytes();
  await regionThenAsk(page, w, 'Buraya yavaş bir elma çiz');
  const running = await until(async () => (await cards(page).locator('[data-testid="board-chat-running"]').count()) === 1 && (await cards(page).locator('[data-testid="board-chat-stop"]').count()) === 1, 5000, 30);
  await sleep(2600);
  const meta = await cards(page).locator('.wbc-meta').innerText().catch(() => '');
  const secs = Number((/(\d+)\s*(s|sn)\b/.exec(meta) ?? [])[1] ?? -1);
  ok(`${tag}: the card shows its ask, the running line, Stop and the elapsed seconds (criterion 2)`, running && secs >= 2 && (await cards(page).getAttribute('data-state')) === 'running', meta);
  await shotPair(page, w, 'b-running');
  await press(cards(page).locator('[data-testid="board-chat-stop"]'), `${tag}: Stop is clickable`);
  const stopped = await until(async () => (await cards(page).locator('[data-testid="board-chat-stopped"]').count()) === 1, 15_000);
  ok(`${tag}: Stop: the card says stopped and the board file is byte-identical (criterion 2)`, stopped && boardBytes() === frozen && (await cards(page).getAttribute('data-state')) === 'stopped', await cards(page).locator('[data-testid="board-chat-stopped"]').innerText().catch(() => ''));
  await shotPair(page, w, 'b-stopped');

  // ── (c) criterion 3: a follow-up continues the card, with the thread ──
  const sentBefore = quickMessages().length;
  const fu = cards(page).locator('[data-testid="board-chat-composer"] textarea');
  await press(fu, `${tag}: the card's field is clickable`);
  await fu.fill('Buraya bir elma ekle');
  await fu.press('Enter');
  const twoTurns = await until(async () => (await cards(page).locator('[data-testid="board-chat-turn"]').count()) === 2, 5000);
  await allSettled(page);
  const last = quickMessages().slice(sentBefore).at(-1)?.msg ?? '';
  const thread = /<chat-thread-[0-9a-f]+>\n([\s\S]*?)\n<\/chat-thread-/.exec(last)?.[1] ?? '';
  ok(`${tag}: the follow-up is a second turn in the same card (criterion 3)`, twoTurns && (await cards(page).count()) === 1);
  ok(`${tag}: …and the server sent the model the card's thread (the first ask)`, thread.includes('yavaş bir elma'), thread.slice(0, 200));
  ok(`${tag}: …which ran: done with Undo`, (await cards(page).locator('[data-testid="board-quick-undo"]').count()) === 1);
  await shotPair(page, w, 'c-follow-up');

  // ── (d) criterion 4: pan and zoom, the card rides its spot, its size unchanged ──
  {
    const s0 = await sceneOf(page);
    const c0 = await spotCentre(page);
    const anchor = toScene(s0, c0.x, c0.y);
    const b0 = await cards(page).boundingBox();
    await setView(page, { dx: -30, dy: 40 });
    await page.waitForTimeout(500);
    const s1 = await sceneOf(page);
    const c1 = await spotCentre(page);
    const e1 = screen(s1, anchor.x, anchor.y);
    const b1 = await cards(page).boundingBox();
    ok(`${tag}: pan: the view moved, the card's spot follows its point (criterion 4)`, (s1.scrollX !== s0.scrollX || s1.scrollY !== s0.scrollY) && Math.abs(c1.x - e1.x) <= 3 && Math.abs(c1.y - e1.y) <= 3, JSON.stringify({ c1, e1 }));
    ok(`${tag}: pan: the card's size is unchanged`, Math.abs(b1.width - b0.width) <= 1 && Math.abs(b1.height - b0.height) <= 1, JSON.stringify({ b0, b1 }));
    await shotPair(page, w, 'd-panned');
    const zTo = Math.abs(s1.zoom - 1.3) < 0.05 ? 0.8 : 1.3;
    await setView(page, { zoom: zTo });
    await page.waitForTimeout(600);
    const s2 = await sceneOf(page);
    const c2 = await spotCentre(page);
    const e2 = screen(s2, anchor.x, anchor.y);
    const b2 = await cards(page).boundingBox();
    ok(`${tag}: zoom: the zoom changed, the spot follows its point (criterion 4)`, Math.abs(s2.zoom - s1.zoom) > 0.01 && Math.abs(c2.x - e2.x) <= 3 && Math.abs(c2.y - e2.y) <= 3, JSON.stringify({ zoom: [s1.zoom, s2.zoom], c2, e2 }));
    ok(`${tag}: zoom: the card's size is unchanged`, Math.abs(b2.width - b0.width) <= 1 && Math.abs(b2.height - b0.height) <= 1, JSON.stringify({ b0, b2 }));
    await shotPair(page, w, 'd-zoomed');
    await setView(page, { zoom: s1.zoom });
  }

  // ── (f) criterion 6: reload and board switch bring the cards back ──
  const onServer = (await apiCards()).filter((c) => c.board === A).length;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openBoard(page, 'Sunum düzenleri', 4);
  const back = await until(async () => (await shown(page)) === onServer && onServer >= 3, 10_000);
  // The open card's spot may land out of the reloaded view: it waits there as an edge pointer
  // (criterion 4); its pointer takes the view to it, as the owner would.
  for (let i = 0; (await cards(page).count()) === 0 && i < (await pointers(page).count()); i += 1) {
    await pointers(page).nth(i).click().catch(() => {});
    await page.waitForTimeout(600);
  }
  ok(`${tag}: after a reload every card is back (criterion 6)`, back && (await cards(page).locator('[data-testid="board-chat-turn"]').count()) === 2, `${onServer} on the server, ${await cards(page).count()} cards + ${await pills(page).count()} pills + ${await pointers(page).count()} pointers`);
  await shotPair(page, w, 'f-after-reload');
  await headClear(page, `${tag} after a reload`);
  await openBoard(page, 'Yol haritası', 2);
  ok(`${tag}: the other board shows none of them`, await until(async () => (await shown(page)) === 0, 5000));
  await openBoard(page, 'Sunum düzenleri', 4);
  ok(`${tag}: back on the board, the cards are back`, await until(async () => (await shown(page)) === onServer, 8000));
  // A turn that ends while another board is open.
  await regionThenAsk(page, w, 'Buraya yavaş bir elma çiz');
  await until(async () => (await cards(page).locator('[data-testid="board-chat-running"]').count()) === 1, 5000);
  await openBoard(page, 'Yol haritası', 2);
  await sleep(23_000);
  await openBoard(page, 'Sunum düzenleri', 4);
  const endedAway = await until(async () => (await cards(page).locator('[data-testid="board-chat-done"][data-note="done"]').count()) === 1 && (await cards(page).locator('[data-testid="board-quick-undo"]').count()) === 1, 15_000);
  ok(`${tag}: a turn that ended while another board was open shows its result and Undo on return (criterion 6)`, endedAway, await cards(page).first().innerText().catch(() => ''));
  await shotPair(page, w, 'f-ended-away');
  await headClear(page, `${tag} after a return`);

  // ── (e) criterion 5: the tick ──
  const tickedId = (await apiCards()).find((c) => c.board === A && c.open)?.id;
  const before = await shown(page);
  await press(cards(page).locator('[data-testid="board-chat-tick"]'), `${tag}: the tick is clickable`);
  const closed = await until(async () => (await shown(page)) === before - 1, 4000);
  ok(`${tag}: the tick closes the card (criterion 5)`, closed && !(await apiCards()).some((c) => c.id === tickedId));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openBoard(page, 'Sunum düzenleri', 4);
  await page.waitForTimeout(1500);
  ok(`${tag}: …and it does not come back after a reload`, (await shown(page)) === before - 1);
  // The tick on a running turn stops it and closes the card.
  const applesNow = apples(await sceneOf(page));
  await regionThenAsk(page, w, 'Buraya yavaş bir elma çiz');
  await until(async () => (await cards(page).locator('[data-testid="board-chat-running"]').count()) === 1, 5000);
  const n0 = await shown(page);
  await press(cards(page).locator('[data-testid="board-chat-tick"]'), `${tag}: the tick on a running card is clickable`);
  ok(`${tag}: the tick on a running turn closes the card at once (criterion 5)`, await until(async () => (await shown(page)) === n0 - 1, 4000));

  // ── (i) criterion 9 (owner 27 Nov, "yeni bir session değil mi her mesaj?"): a second Quick send
  // on another spot while one runs starts at once, side by side; nothing waits in the queue row ──
  await regionThenAsk(page, w, 'Buraya yavaş bir elma çiz');
  await until(async () => (await cards(page).locator('[data-testid="board-chat-running"]').count()) === 1, 5000);
  // Another spot: the first area left the board at its send, so the same screen spot would be the
  // same area, which rightly waits (criterion 9). Pan to fresh room first.
  await setView(page, { dx: -Math.round(w.width * 0.6), dy: 0 });
  await page.waitForTimeout(400);
  // Slow too, so the shot shows both running at once.
  await regionThenAsk(page, w, 'Buraya yavaş bir elma çiz');
  const runningNow = async () => (await cards(page).locator('[data-testid="board-chat-running"]').count()) + (await page.locator('[data-testid="board-chat-pill"][data-state="running"], [data-testid="board-chat-pointer"][data-state="running"]').count());
  const sideBySide = await until(async () => (await runningNow()) === 2 && (await page.locator('[data-testid="board-queue"]').count()) === 0 && (await page.locator('[data-testid="board-chat-waiting"]').count()) === 0, 4000);
  ok(`${tag}: a second Quick send while one runs starts at once, side by side; no queue row, no Waiting pill (criterion 9)`, sideBySide,
    `${await runningNow()} running, ${await page.locator('[data-testid="board-queue"]').count()} queue rows`);
  await shotPair(page, w, 'i-side-by-side');
  if (phone) {
    // ── (j) criterion 11: a card open, the Super window open and the other running pill, at 390 ──
    if ((await cards(page).count()) === 0) await page.locator('[data-testid="board-chat-pill"] .wbc-pill-open').first().click().catch(() => {});
    // Its spot out of view: its edge pointer takes the view there, then the pill opens it.
    if ((await cards(page).count()) === 0 && (await pointers(page).count()) > 0) {
      await pointers(page).first().click().catch(() => {});
      await page.waitForTimeout(600);
      if ((await cards(page).count()) === 0) await page.locator('[data-testid="board-chat-pill"] .wbc-pill-open').first().click().catch(() => {});
    }
    await dockPill(page).click().catch(() => {});
    const both = await until(async () => (await dockWin(page).count()) === 1, 6000);
    ok(`${tag}: a card, the Super window and the other job's pill at once (criterion 11)`, both && (await cards(page).count()) === 1 && (await pills(page).count()) + (await pointers(page).count()) >= 1,
      `${await cards(page).count()} cards, ${await dockWin(page).count()} windows, ${await pills(page).count()} pills, ${await pointers(page).count()} pointers`);
    await shotPair(page, w, 'j-card-window-pill');
    await page.locator('[data-testid="super-dock-minimize"]').first().click().catch(() => {});
  }
  const bothDone = await until(async () => (await runningNow()) === 0, 35_000);
  await allSettled(page);
  ok(`${tag}: …and both finish`, bothDone && (await cards(page).locator('[data-testid="board-chat-done"][data-note="done"]').count()) === 1);
  await sleep(1500);
  ok(`${tag}: the ticked running turn never drew (2 apples for 2 finished adds, not 3)`, apples(await sceneOf(page)) === applesNow + 2, `${applesNow} → ${apples(await sceneOf(page))} apples`);

  // ── (e) Close done ──
  const bar = page.locator('[data-testid="board-chats-bar"]');
  ok(`${tag}: with 2+ cards the bar shows`, (await bar.count()) === 1, await bar.innerText().catch(() => ''));
  await shotPair(page, w, 'e-bar');
  await press(page.getByTestId('board-chats-close-done'), `${tag}: Close done is clickable`);
  ok(`${tag}: Close done closes every finished card`, await until(async () => (await cards(page).count()) + (await pills(page).count()) === 0, 5000) && (await apiCards()).filter((c) => c.board === A).length === 0);
  await shotPair(page, w, 'e-closed-done');

  // ── (g) criterion 7: a Super send opens no card, the Super window, the purple dot ──
  ok(`${tag}: Super mode`, await setMode(page, 'super'));
  await page.keyboard.press('Escape');
  const sw = await emptySpot(page, phone ? 110 : 200, phone ? 80 : 140);
  if (sw) { await drag(page, sw); await until(async () => (await page.locator('[data-testid="board-region"]').count()) === 1, 3000); }
  await ask(page, `SUPER-WORK ${tag} bunu üç slayta çevir`);
  const win = await until(async () => (await dockWin(page).count()) === 1, 8000);
  const dot = await until(async () => (await page.locator('[data-testid="board-super-dot"]').count()) === 1, 6000);
  ok(`${tag}: a Super send opens no card (criterion 7)`, (await cards(page).count()) === 0);
  ok(`${tag}: …the Super's window opens`, win);
  ok(`${tag}: …the purple dot marks the spot`, dot);
  ok(`${tag}: …and the Super received the words`, await until(async () => superFrames().some((f) => f.blocks.join('\n').includes(`SUPER-WORK ${tag}`)), 15_000));
  await shotPair(page, w, 'g-super-sent');
  await page.locator('[data-testid="super-dock-minimize"]').first().click().catch(() => {});
  await page.waitForTimeout(500);
  if (dot) await shotPair(page, w, 'g-super-dot');
  ok(`${tag}: the dot goes once the Super's work ends`, await until(async () => (await page.locator('[data-testid="board-super-dot"]').count()) === 0, 30_000));
  // Ask Super on a finished card.
  ok(`${tag}: back to Quick`, await setMode(page, 'quick'));
  await ask(page, `Bu hafta kaç görev kapattık ${tag}?`);
  await until(async () => (await cards(page).locator('[data-testid="board-quick-ask-super"]').count()) === 1, 15_000);
  await press(cards(page).locator('[data-testid="board-quick-ask-super"]'), `${tag}: Ask Super is clickable`);
  ok(`${tag}: Ask Super on a finished card marks it "Sent to Super" (criterion 7)`, await until(async () => (await cards(page).locator('[data-testid="board-chat-sent-super"]').count()) === 1, 30_000));
  ok(`${tag}: …and the Super got the card's ask`, await until(async () => superFrames().some((f) => f.blocks.join('\n').includes(`kaç görev kapattık ${tag}`)), 15_000));
  await page.locator('[data-testid="super-dock-minimize"]').first().click().catch(() => {});
  await page.waitForTimeout(500);
  await shotPair(page, w, 'g-sent-to-super');
  await cards(page).locator('[data-testid="board-chat-tick"]').click().catch(() => {});

  // ── (h) criterion 8: the corner pill at every width ──
  const widths = phone ? [[390, 844]] : [[1024, 768], [1280, 800], [1440, 900]];
  for (const [vw, vh] of widths) {
    await page.setViewportSize({ width: vw, height: vh });
    await page.waitForTimeout(700);
    await pillChecks(page, `${tag} ${vw}`);
  }
  await shotPair(page, w, 'h-pill');
  await dockPill(page).click().catch(() => {});
  ok(`${tag}: the corner pill opens the Super window (criterion 8)`, await until(async () => (await dockWin(page).count()) === 1, 6000));
  await shotPair(page, w, 'h-window');
  await page.locator('[data-testid="super-dock-minimize"]').first().click().catch(() => {});
}

await app.look('/?vault=proj', async (page, w) => {
  try {
    await flow(page, w);
  } catch (err) {
    ok(`${w.name}: the flow ran to its end`, false, String(err?.message ?? err).split('\n')[0]);
    const file = join(app.shots, `zz-${w.name}-threw.png`);
    await page.screenshot({ path: file }).catch(() => {});
    app.taken.push(file);
  }
}, { name: 'board-chat-end' });

// /api/super/first-read answers 403 in a scratch HOME (no owner token): known noise, as in wb-sol-panel.mjs.
for (let i = app.findings.length - 1; i >= 0; i--) if (/first-read|status of 403 \(Forbidden\)/.test(app.findings[i])) app.findings.splice(i, 1);
const failed = results.filter((r) => !r.pass).length;
const code = await app.finish();
process.stdout.write(`${results.length - failed}/${results.length} checks passed\n`);
process.exit(failed === 0 && code === 0 ? 0 : 1);
