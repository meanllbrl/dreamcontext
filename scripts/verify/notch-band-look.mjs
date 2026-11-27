#!/usr/bin/env node
/**
 * The notch's question card (owner chose A, 2026-11-27): a question, a permission, a finish or a
 * stopped automation opens a 440 px CARD whose first row straddles the camera (who left, the
 * action right, nothing under the housing), the WHAT on up to two lines, the WHERE small and grey.
 * Folded with an unanswered ask, the notch is the 288 px COMPACT (asker face + "?"); a hover opens
 * the same ask's card again. This drives the REAL `Notch` component (the dashboard's own source
 * through Vite, `?assistant=1`) in Chromium on a desktop with a MacBook camera housing.
 *
 *   node scripts/verify/notch-band-look.mjs <out-dir>
 *
 * - The Tauri bridge is a stub: `assistant_geometry` answers a 14" MacBook's housing (200 x 37
 *   at the top of a 1512 px screen) and every `set_frames` is recorded; the page sizes the
 *   notch's iframe to that frame, so the photograph is the window the notch seated itself into.
 * - Every /api route is stubbed (no server, no owner data). A scene's `before` is served first,
 *   its `after` from `switchAt` ms on (an arrival listed at boot never peeks).
 * - Checks, per card: painted width 440 +- 1, the window is the card, no row-1 element intersects
 *   the housing rect, the WHAT's line count and clamp, the permission's buttons inside the card,
 *   no page errors. Compact: pill 288 +- 1, the face and "?", a hover opens the ask's card, an
 *   event peek that drains over the compact folds back to the compact.
 * - Writes result-<n>.png at 1280 px wide (the width of the owner's ref-1 crop).
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.argv[2] ?? join(REPO, 'tmp', 'notch-band-look');
mkdirSync(OUT, { recursive: true });

const GEO = { x: 0, y: 0, width: 1512, height: 982, notch_width: 200, notch_height: 37 };
const CARD_W = 440;
const COMPACT_W = GEO.notch_width + 88;
const SHOT_W = 1280;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function startVite(port) {
  const vite = spawn(join(REPO, 'node_modules', '.bin', 'vite'), ['--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: join(REPO, 'dashboard'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BROWSER: 'none' },
  });
  let log = '';
  vite.stdout.on('data', (d) => { log += d; });
  vite.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/`); if (r.ok) return vite; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  vite.kill();
  throw new Error(`vite did not start:\n${log}`);
}

/** The Tauri bridge the notch talks to, as an init script (runs in the notch's iframe). */
const tauriStub = (seenAsks) => `(() => {
  if (!location.search.includes('assistant=1')) return;
  ${seenAsks ? `try { localStorage.setItem('dc.notch.seenAsks', ${JSON.stringify(JSON.stringify(seenAsks))}); } catch {}` : ''}
  const GEO = ${JSON.stringify(GEO)};
  let frame = { x: 0, y: 0, width: 300, height: 37 };
  let cb = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'assistant' }, currentWebview: { windowLabel: 'assistant', label: 'assistant' } },
    transformCallback: (fn) => { const id = ++cb; window['_' + id] = fn; return id; },
    unregisterCallback: () => {},
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      switch (cmd) {
        case 'assistant_geometry': return GEO;
        case 'set_frames':
          for (const it of (args && args.items) || []) { frame = { x: it.x, y: it.y, width: it.width, height: it.height }; window.parent.postMessage({ notchFrame: frame }, '*'); }
          return null;
        case 'plugin:window|is_visible': return true;
        case 'plugin:window|scale_factor': return 1;
        case 'plugin:window|outer_position': case 'plugin:window|inner_position': return { x: frame.x, y: frame.y };
        case 'plugin:window|outer_size': case 'plugin:window|inner_size': return { width: frame.width, height: frame.height };
        case 'plugin:event|listen': return ++cb;
        default: return null;
      }
    },
  };
  document.addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style');
    s.textContent = 'html, body, #root { background: transparent !important; }';
    document.head.appendChild(s);
  });
})();`;

const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

function routesFor(page, scene) {
  const S = { t0: 0 };
  const switchAt = scene.switchAt ?? 5000;
  const state = () => { if (!S.t0) S.t0 = Date.now(); return Date.now() - S.t0 > switchAt ? scene.after : scene.before; };
  return page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/')) return route.continue();
    if (path === '/api/assistant/inbox') {
      const st = state();
      return route.fulfill(json({ lookingAt: null, lookingAtSession: null, events: st.events ?? [], posts: st.posts ?? [], running: st.running ?? [], tasks: [], muted: [] }));
    }
    if (path === '/api/assistant/glance') return route.fulfill(json({ chats: state().chats ?? [], delegations: [] }));
    if (path === '/api/assistant/rollup') {
      const st = state();
      return route.fulfill(json({ starting: 0, working: st.working ?? 0, stale: 0, asking: (st.chats ?? []).filter((c) => c.ask).length, idle: 0, proposals: 0 }));
    }
    if (path === '/api/assistant/proposals') return route.fulfill(json({ proposals: [] }));
    if (path === '/api/assistant/status') return route.fulfill(json({ configured: false, config: null, avatar: null }));
    if (path === '/api/health') return route.fulfill(json({ ok: true }));
    return route.fulfill(json({}));
  });
}

const SINCE = new Date(Date.now() - 3 * 60_000).toISOString();
const SUPER = { kind: 'super', name: 'Super', logo: false };
const ASK = (vault, kind, text, asker, tool = '') => ({
  sessionId: `s-${vault}`, vault, activity: 'asking', title: '', since: SINCE, asker,
  ask: { id: `a-${kind}`, kind, tool, text },
});
const Q90 = 'Haftalık satış raporu her pazartesi sabah ekip kanalına kendiliğinden gönderilsin mi, yoksa elle mi?';
const Q200 = 'Ajandanın yeni düzeni maketteki gibi kodlansın mı, yoksa önce Waiting on you bölümü ayrı bir sütuna mı taşınsın; ikisi birlikte yapılırsa bu hafta sonuna kadar bitmez, sırayı sen seç, ben ona göre başlarım.';
const MCP = 'mcp__claude_ai_Notion__notion-query-multiple-data-sources';
const OWNER_Q = ASK('acme-storefront-knowledge-base', 'question', Q90, SUPER);
const POST = { key: 'dreamcontext::darwin-gece::r1', vault: 'dreamcontext', slug: 'darwin-gece', title: 'darwin-gece', hasPhoto: false, runId: 'r1', at: new Date().toISOString(), status: 'timeout', textFrom: 'error', text: 'TIMEOUT: automation exceeded its 60-minute timeout', needsYou: false, asked: false, newestId: 'e1' };
const FINISHED = { id: 'n-tilki', kind: 'finished', at: Date.now(), sessionId: 's-tilki', vault: 'tilki', mode: '', title: 'ajanda düzeni', lastText: '3 dosya değişti, testler geçti.' };
const QUIET = { working: 1 };

const CARD_SCENES = [
  { n: 1, name: 'owner case: Super asks in acme-storefront-knowledge-base', after: { ...QUIET, chats: [OWNER_Q] },
    expect: { who: 'Super', right: ['Answer'], maxLines: 2, clamped: false, where: 'acme-storefront-knowledge-base' }, withQuiet: true },
  { n: 2, name: '200-char question', after: { ...QUIET, chats: [ASK('tilki', 'question', Q200, { kind: 'chat', name: 'Claude' })] },
    expect: { who: 'Claude', right: ['Answer'], lines: 2, clamped: true } },
  { n: 3, name: 'permission: unbreakable MCP tool, long meta', after: { ...QUIET, chats: [ASK('acme-storefront-knowledge-base-very-long-project-name', 'permission', `${MCP} {"data_source_urls":["collection://a","collection://b"],"query":"weekly"}`, { kind: 'chat', name: 'Claude' }, MCP)] },
    expect: { who: 'Claude', tool: MCP, foot: ['Deny', 'Allow'] } },
  { n: 4, name: 'long member name', after: { ...QUIET, chats: [ASK('dreamcontext', 'question', 'Fiyat sayfası bu hafta mı yayına girsin?', { kind: 'member', name: 'Atlas, the strategist who owns pricing and packaging', slug: 'strateji', hasPhoto: false })] },
    expect: { right: ['Answer'], maxLines: 2 } },
  { n: 5, name: 'finished', after: { ...QUIET, events: [FINISHED] }, expect: { right: ['Open'] } },
  { n: 6, name: 'stopped automation', after: { ...QUIET, posts: [POST] }, expect: { right: ['Retry'] } },
];

/** The desktop the notch sits on: a wallpaper, the menu bar, a window, the camera housing. */
function deskHtml(base) {
  return `<!doctype html><html><head><style>
    html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
    .desk { position: absolute; inset: 0; background: radial-gradient(120% 140% at 30% 0%, #1d3557 0%, #10192e 45%, #070b16 100%); }
    .menubar { position: absolute; inset: 0 0 auto 0; height: 37px; display: flex; align-items: center; justify-content: space-between; padding: 0 18px; background: rgb(10 14 26 / 0.55); color: #e8eaf0; font: 500 13px -apple-system, system-ui, sans-serif; }
    .menubar span { margin-right: 18px; } .menubar b { font-weight: 700; margin-right: 18px; }
    .win { position: absolute; top: 56px; left: 50%; translate: -50% 0; width: 1300px; height: 400px; border-radius: 12px; background: #f7f7fb; box-shadow: 0 20px 60px rgb(0 0 0 / 0.45); }
    .housing { position: absolute; top: 0; left: 50%; width: ${GEO.notch_width}px; height: ${GEO.notch_height}px; translate: -50% 0; background: #000; border-radius: 0 0 12px 12px; z-index: 1; }
    iframe { position: absolute; top: 0; left: 50%; translate: -50% 0; border: 0; background: transparent; z-index: 2; color-scheme: dark; }
  </style></head><body>
    <div class="desk"></div><div class="win"></div>
    <div class="menubar"><div><b></b><b>Finder</b><span>File</span><span>Edit</span><span>View</span><span>Go</span><span>Window</span><span>Help</span></div><div><span>100%</span><span>Wi-Fi</span><span>Per 27 Kas 14:10</span></div></div>
    <div class="housing"></div>
    <iframe id="notch" allowtransparency="true" src="${base}/?assistant=1" width="300" height="37"></iframe>
    <script>
      addEventListener('message', (e) => { const f = e.data && e.data.notchFrame; if (!f) return; const el = document.getElementById('notch'); el.width = f.width; el.height = f.height; window.__frames = (window.__frames || []).concat([f]); });
    </script>
  </body></html>`;
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${JSON.stringify(detail)}`}`);
}

const VIEW = { width: GEO.width, height: 320 };

async function openDesk(browser, base, scene) {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2, colorScheme: 'dark' });
  await ctx.addInitScript(tauriStub(scene.seenAsks));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
  await routesFor(page, scene);
  // Same origin as the notch: the app draws nothing when a page of another origin frames it.
  await page.route(`${base}/__notch-desk`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: deskHtml(base) }));
  await page.goto(`${base}/__notch-desk`);
  const frame = await (await page.waitForSelector('#notch')).contentFrame();
  await frame.waitForSelector('.dc-notch', { timeout: 30000, state: 'attached' });
  return { ctx, page, frame, errors };
}

/** The card's geometry in PAGE coordinates (the iframe's offset added). */
async function measureCard(page, frame) {
  const off = await page.evaluate(() => document.getElementById('notch').getBoundingClientRect().left);
  const m = await frame.evaluate(() => {
    const card = document.querySelector('.dc-card');
    const r = (el) => el.getBoundingClientRect().toJSON();
    const row = card.querySelector('.dc-card__row');
    const leaves = [...row.querySelectorAll('.dc-face, .dc-card__who, .dc-card__btn, .dc-card__tool')]
      .map((el) => ({ cls: el.className, ...r(el) })).filter((x) => x.width > 0);
    const what = card.querySelector('.dc-card__what');
    const lh = parseFloat(getComputedStyle(what).lineHeight);
    return {
      kind: card.dataset.kind,
      card: r(card),
      leaves,
      who: card.querySelector('.dc-card__who')?.textContent ?? null,
      right: [...card.querySelectorAll('.dc-card__wing--right .dc-card__btn')].map((b) => b.textContent),
      tool: card.querySelector('.dc-card__tool')?.textContent ?? null,
      foot: [...card.querySelectorAll('.dc-card__btns .dc-card__btn')].map((b) => ({ text: b.textContent, ...r(b) })),
      where: [...card.querySelectorAll('.dc-card__where')].map((e) => e.textContent).join(' '),
      whatText: what.textContent,
      lines: Math.round(what.clientHeight / lh),
      clamped: what.scrollHeight > what.clientHeight + 1,
      notchClasses: document.querySelector('.dc-notch').className,
      pillHidden: getComputedStyle(document.querySelector('.dc-notch__pill')).visibility === 'hidden',
      // The face's ring (box-shadow, 3.5 px) must fit inside its wing, which clips.
      ringFits: (() => {
        const f = card.querySelector('.dc-face');
        if (!f?.hasAttribute('data-ring')) return true;
        const a = f.getBoundingClientRect();
        const w = f.closest('.dc-card__wing').getBoundingClientRect();
        return a.top - 3.5 >= w.top - 0.5 && a.bottom + 3.5 <= w.bottom + 0.5 && a.left - 3.5 >= w.left - 0.5;
      })(),
    };
  });
  const shift = (x) => ({ ...x, left: x.left + off, right: x.right + off });
  return { ...m, card: shift(m.card), leaves: m.leaves.map(shift), foot: m.foot.map(shift) };
}

function cardChecks(tag, m, frames, errors, e) {
  const gapL = VIEW.width / 2 - GEO.notch_width / 2;
  const gapR = VIEW.width / 2 + GEO.notch_width / 2;
  check(`${tag}: card painted ${CARD_W} +- 1 wide (${m.card.width.toFixed(1)})`, Math.abs(m.card.width - CARD_W) <= 1, m.card);
  check(`${tag}: card centred on the camera`, Math.abs((m.card.left + m.card.right) / 2 - VIEW.width / 2) <= 1, m.card);
  const under = m.leaves.filter((l) => l.top < GEO.notch_height && l.right > gapL + 0.5 && l.left < gapR - 0.5);
  check(`${tag}: no row-1 element under the housing (${m.leaves.length} checked)`, under.length === 0, { gapL, gapR, under });
  const last = frames[frames.length - 1];
  check(`${tag}: the window is the card (${last?.width}x${last?.height})`, !!last && last.width === CARD_W && last.height >= Math.floor(m.card.height), { last, card: m.card });
  if (e.who) check(`${tag}: who is "${e.who}"`, m.who === e.who, m.who);
  if (e.right) check(`${tag}: camera row action [${e.right.join(', ')}]`, JSON.stringify(m.right) === JSON.stringify(e.right), m.right);
  if (e.tool) check(`${tag}: the tool sits in the camera row`, m.tool === e.tool, m.tool);
  if (e.foot) {
    check(`${tag}: [${e.foot.join(', ')}] on the bottom row`, JSON.stringify(m.foot.map((f) => f.text)) === JSON.stringify(e.foot), m.foot);
    check(`${tag}: both buttons fully inside the card`, m.foot.every((f) => f.left >= m.card.left - 0.5 && f.right <= m.card.right + 0.5 && f.bottom <= m.card.bottom + 0.5), { card: m.card, foot: m.foot });
  }
  if (e.maxLines) check(`${tag}: the question on <= ${e.maxLines} lines (${m.lines})`, m.lines >= 1 && m.lines <= e.maxLines, m.lines);
  if (e.lines) check(`${tag}: the question on exactly ${e.lines} lines (${m.lines})`, m.lines === e.lines, m.lines);
  if (e.clamped !== undefined) check(`${tag}: ${e.clamped ? 'clamped with an ellipsis' : 'never ellipsized'}`, m.clamped === e.clamped, { clamped: m.clamped, text: m.whatText });
  if (e.where) check(`${tag}: the project in full ("${e.where}")`, m.where.includes(e.where), m.where);
  check(`${tag}: the pill's face and ears are hidden behind the card`, m.notchClasses.includes('dc-notch--peek') && m.pillHidden, m);
  check(`${tag}: the face's ask ring is never clipped`, m.ringFits, m.leaves);
  check(`${tag}: no page errors`, errors.length === 0, errors);
}

const clip = (h) => ({ x: VIEW.width / 2 - SHOT_W / 4, y: 0, width: SHOT_W / 2, height: Math.min(VIEW.height, Math.ceil(h) + 40) });

async function cardScene(browser, base, scene) {
  const { ctx, page, frame, errors } = await openDesk(browser, base, { ...scene, before: QUIET });
  const shots = [];
  if (scene.withQuiet) { await page.waitForTimeout(2500); shots.push(await page.screenshot({ clip: clip(37) })); }
  await frame.waitForSelector('.dc-card', { timeout: 20000, state: 'attached' });
  await page.waitForTimeout(900); // the drop-in settles, the window lands on the card
  const m = await measureCard(page, frame);
  cardChecks(`${scene.n} ${scene.name}`, m, await page.evaluate(() => window.__frames || []), errors, scene.expect);
  shots.push(await page.screenshot({ clip: clip(m.card.height) }));
  await ctx.close();
  return shots;
}

/** Folded with the owner's question waiting: compact, hover card, an event drains back to it. */
async function compactScene(browser, base) {
  const scene = {
    seenAsks: [`${OWNER_Q.sessionId}:${OWNER_Q.ask.id}`],
    before: { ...QUIET, chats: [OWNER_Q] },
    after: { ...QUIET, chats: [OWNER_Q], posts: [POST] },
    switchAt: 14_000,
  };
  const { ctx, page, frame, errors } = await openDesk(browser, base, scene);
  const shots = [];
  const tag = '7 compact';
  await frame.waitForSelector('.dc-notch--compact', { timeout: 20000, state: 'attached' });
  await page.waitForTimeout(1200);
  const pill = () => frame.evaluate(() => {
    const p = document.querySelector('.dc-notch__pill');
    return {
      w: p.getBoundingClientRect().width,
      classes: document.querySelector('.dc-notch').className,
      ask: document.querySelector('.dc-notch__ask')?.textContent ?? null,
      face: !!document.querySelector('.dc-notch__ear--left .dc-face'),
      card: !!document.querySelector('.dc-card'),
    };
  });
  const c = await pill();
  check(`${tag}: a reload with a waiting ask boots folded as the compact`, c.classes.includes('dc-notch--compact') && !c.card, c);
  check(`${tag}: pill ${COMPACT_W} +- 1 wide (${c.w.toFixed(1)})`, Math.abs(c.w - COMPACT_W) <= 1, c);
  check(`${tag}: the asker's face left, "?" right`, c.face && c.ask === '?', c);
  shots.push(await page.screenshot({ clip: clip(37) }));

  await frame.hover('.dc-notch__pill');
  await frame.waitForSelector('.dc-card', { timeout: 5000, state: 'attached' });
  await page.waitForTimeout(700);
  const h = await measureCard(page, frame);
  cardChecks(`${tag}: hover`, h, await page.evaluate(() => window.__frames || []), errors, { who: 'Super', right: ['Answer'], where: 'acme-storefront-knowledge-base' });
  shots.push(await page.screenshot({ clip: clip(h.card.height) }));
  await page.mouse.move(VIEW.width / 2, VIEW.height - 10);
  await frame.waitForSelector('.dc-card', { timeout: 5000, state: 'detached' });
  check(`${tag}: leaving folds the hover card back to the compact`, (await pill()).classes.includes('dc-notch--compact'), await pill());

  const peeked = await frame.waitForSelector('.dc-card[data-kind="post"]', { timeout: 20000, state: 'attached' }).then(() => true, () => false);
  check(`${tag}: a stopped automation peeks over the compact`, peeked, null);
  await frame.waitForSelector('.dc-card', { timeout: 35000, state: 'detached' });
  await page.waitForTimeout(800);
  const back = await pill();
  check(`${tag}: the drained event folds back to the compact, not the pill`, back.classes.includes('dc-notch--compact') && Math.abs(back.w - COMPACT_W) <= 1 && back.ask === '?', back);
  check(`${tag}: no page errors`, errors.length === 0, errors);
  await ctx.close();
  return shots;
}

/** Stack the shots at SHOT_W px. */
async function compose(browser, shots) {
  const ctx = await browser.newContext({ viewport: { width: SHOT_W, height: 100 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const imgs = shots.map((b) => `<img src="data:image/png;base64,${b.toString('base64')}">`).join('<div class="sep"></div>');
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:#eeeef3}img{display:block;width:${SHOT_W}px;height:auto}.sep{height:24px}</style><div id="c">${imgs}</div>`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  const buf = await (await page.$('#c')).screenshot();
  await ctx.close();
  return buf;
}

const port = await freePort();
const vite = await startVite(port);
const browser = await chromium.launch();
const base = `http://127.0.0.1:${port}`;
try {
  for (const scene of CARD_SCENES) {
    writeFileSync(join(OUT, `result-${scene.n}.png`), await compose(browser, await cardScene(browser, base, scene)));
    console.log(`wrote result-${scene.n}.png`);
  }
  writeFileSync(join(OUT, 'result-7.png'), await compose(browser, await compactScene(browser, base)));
  console.log('wrote result-7.png');
} finally {
  await browser.close();
  vite.kill();
}
const failed = checks.filter((c) => !c.ok);
console.log(`${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
