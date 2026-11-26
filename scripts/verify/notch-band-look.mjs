#!/usr/bin/env node
/**
 * The notch band, r4 (owner, 2026-11-26): ONE floor, the band the camera sits in IS the
 * notification. This drives the REAL `Notch` component (the dashboard's own source through
 * Vite, `?assistant=1`) in Chromium and photographs each state on a desktop with a MacBook
 * camera housing, the way the owner sees it under the menu bar.
 *
 *   node scripts/verify/notch-band-look.mjs <out-dir> [ref-dir]
 *
 * - The Tauri bridge is a stub: `assistant_geometry` answers a 14" MacBook's housing (200 x 37
 *   at the top of a 1512 px screen) and every `set_frames` the notch asks for is recorded; the
 *   page sizes the notch's iframe to exactly that frame, so what is photographed is the window
 *   the notch seated itself into, not a guess.
 * - Every /api route is stubbed (no server, no owner data): a quiet idle notch first, then the
 *   state arrives on the next poll, as it does live (an arrival listed at boot never peeks).
 * - Checks, per state: the pill row is hidden, the band is one row (two for the permission),
 *   the band's window is never wider than 560 px, and the title + button straddle the housing
 *   (nothing drawn under the camera).
 * - With a ref dir, each result-<n>.png is resized to its ref-<n>.png's width.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.argv[2] ?? join(REPO, 'tmp', 'notch-band-look');
const REF = process.argv[3] ?? null;
mkdirSync(OUT, { recursive: true });

const GEO = { x: 0, y: 0, width: 1512, height: 982, notch_width: 200, notch_height: 37 };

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
const TAURI_STUB = `(() => {
  if (!location.search.includes('assistant=1')) return;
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

/** One scene's live data: `before` for the first 5 s (what is listed at boot never peeks; dev StrictMode polls twice at once), `after` from then on. */
function routesFor(page, scene) {
  const S = { t0: 0 };
  const state = () => { if (!S.t0) S.t0 = Date.now(); return Date.now() - S.t0 > 5000 ? scene.after : scene.before; };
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

const CHAT = (kind, text, tool = '') => ({ sessionId: 's-tilki', vault: 'tilki', activity: 'asking', title: '', ask: { id: `a-${kind}`, kind, tool, text } });
const POST = { key: 'dreamcontext::darwin-gece::r1', vault: 'dreamcontext', slug: 'darwin-gece', title: 'darwin-gece', hasPhoto: false, runId: 'r1', at: '2026-11-26T22:00:00Z', status: 'timeout', textFrom: 'error', text: 'TIMEOUT: automation exceeded its 60-minute timeout', needsYou: false, asked: false, newestId: 'e1' };
const FINISHED = { id: 'n-tilki', kind: 'finished', at: Date.now(), sessionId: 's-tilki', vault: 'tilki', mode: '', title: 'ajanda düzeni', lastText: '3 dosya değişti, testler geçti.' };
const QUIET = { working: 1 };

const SCENES = [
  { n: 1, name: 'stopped', before: QUIET, after: { ...QUIET, posts: [POST] }, expect: { title: 'darwin-gece stopped', buttons: ['Retry'], rows: 1, tone: 'fail' } },
  { n: 2, name: 'permission', before: QUIET, after: { ...QUIET, chats: [CHAT('permission', 'npm test', 'Bash')] }, expect: { title: 'tilki wants to run', buttons: ['Deny', 'Allow'], rows: 2, tone: 'ask' }, withQuiet: true },
  { n: 3, name: 'finished', before: QUIET, after: { ...QUIET, events: [FINISHED] }, expect: { title: 'tilki finished', buttons: ['Open'], rows: 1, tone: 'ok' }, withQuiet: true },
  { n: 4, name: 'desktop', before: QUIET, after: { ...QUIET, chats: [CHAT('question', 'Ajandanın yeni düzeni maketteki gibi kodlansın mı?')] }, expect: { title: 'tilki has a question', buttons: ['Answer'], rows: 1, tone: 'ask' }, desktop: true },
  { n: 5, name: 'question', before: QUIET, after: { ...QUIET, chats: [CHAT('question', 'Ajandanın yeni düzeni maketteki gibi kodlansın mı?')] }, expect: { title: 'tilki has a question', buttons: ['Answer'], rows: 1, tone: 'ask' } },
];

/** The desktop the notch sits on: a wallpaper, the menu bar, a window, the camera housing. */
function deskHtml(base, desktop) {
  return `<!doctype html><html><head><style>
    html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
    .desk { position: absolute; inset: 0; background: radial-gradient(120% 140% at 30% 0%, #1d3557 0%, #10192e 45%, #070b16 100%); }
    .menubar { position: absolute; inset: 0 0 auto 0; height: 37px; display: flex; align-items: center; justify-content: space-between; padding: 0 18px; background: rgb(10 14 26 / 0.55); color: #e8eaf0; font: 500 13px -apple-system, system-ui, sans-serif; }
    .menubar span { margin-right: 18px; } .menubar b { font-weight: 700; margin-right: 18px; }
    .win { position: absolute; top: ${desktop ? 70 : 56}px; left: 50%; translate: -50% 0; width: ${desktop ? 1300 : 980}px; height: ${desktop ? 860 : 400}px; border-radius: 12px; background: #f7f7fb; box-shadow: 0 20px 60px rgb(0 0 0 / 0.45); }
    .housing { position: absolute; top: 0; left: 50%; width: ${GEO.notch_width}px; height: ${GEO.notch_height}px; translate: -50% 0; background: #000; border-radius: 0 0 12px 12px; z-index: 1; }
    iframe { position: absolute; top: 0; left: 50%; translate: -50% 0; border: 0; background: transparent; z-index: 2; color-scheme: normal; }
  </style></head><body>
    <div class="desk"></div><div class="win"></div>
    <div class="menubar"><div><b></b><b>Finder</b><span>File</span><span>Edit</span><span>View</span><span>Go</span><span>Window</span><span>Help</span></div><div><span>100%</span><span>Wi-Fi</span><span>Per 26 Kas 22:41</span></div></div>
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

async function shootScene(browser, base, scene) {
  const view = scene.desktop ? { width: 1512, height: 982 } : { width: 1512, height: 320 };
  const ctx = await browser.newContext({ viewport: view, deviceScaleFactor: 2, colorScheme: 'dark' });
  await ctx.addInitScript(TAURI_STUB);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
  await routesFor(page, scene);
  // Same origin as the notch: the app draws nothing when a page of another origin frames it.
  await page.route(`${base}/__notch-desk`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: deskHtml(base, scene.desktop) }));
  await page.goto(`${base}/__notch-desk`);
  const frame = await (await page.waitForSelector('#notch')).contentFrame();
  await frame.waitForSelector('.dc-notch', { timeout: 30000, state: 'attached' }).catch(async (e) => { console.log('frame body:', (await frame.content()).slice(0, 1500), errors); throw e; });
  let quietShot = null;
  if (scene.withQuiet) {
    await page.waitForTimeout(2500);
    quietShot = await page.screenshot({ clip: { x: view.width / 2 - 360, y: 0, width: 720, height: 77 } });
  }
  await frame.waitForSelector('.dc-band', { timeout: 20000, state: 'attached' }).catch(async (e) => { console.log('notch:', await frame.evaluate(() => document.querySelector('.dc-notch')?.outerHTML.slice(0, 1500)), errors); throw e; });
  await page.waitForTimeout(900); // the drop-in settles, the window lands on the band
  const m = await frame.evaluate(() => {
    const root = document.querySelector('.dc-notch');
    const band = document.querySelector('.dc-band');
    const pill = document.querySelector('.dc-notch__pill');
    const title = band.querySelector('.dc-band__title');
    const right = band.querySelector('.dc-band__wing--right');
    const second = band.querySelector('.dc-band__second');
    const br = band.getBoundingClientRect();
    return {
      classes: root.className,
      pillHidden: getComputedStyle(pill).visibility === 'hidden',
      title: title.textContent,
      titleRect: title.getBoundingClientRect().toJSON(),
      buttons: [...right.querySelectorAll('button')].map((b) => b.textContent),
      rightRect: [...right.querySelectorAll('button')].map((b) => b.getBoundingClientRect().toJSON()),
      band: br.toJSON(),
      second: !!second,
      rowH: band.querySelector('.dc-band__wing').getBoundingClientRect().height,
      vw: innerWidth,
      vh: innerHeight,
    };
  });
  const frames = await page.evaluate(() => window.__frames || []);
  const last = frames[frames.length - 1];
  const e = scene.expect;
  check(`${scene.n} ${scene.name}: "${e.title}" left, [${e.buttons.join(', ')}] right`, m.title === e.title && JSON.stringify(m.buttons) === JSON.stringify(e.buttons), m);
  check(`${scene.n} ${scene.name}: avatar and ears hidden (one floor)`, m.pillHidden && m.classes.includes('dc-notch--band') && m.classes.includes(`dc-notch--tone-${e.tone}`), m.classes);
  const centre = m.vw / 2;
  const gapL = centre - GEO.notch_width / 2;
  const gapR = centre + GEO.notch_width / 2;
  check(`${scene.n} ${scene.name}: nothing under the camera (title ends left of it, buttons start right of it)`,
    m.titleRect.right <= gapL + 0.5 && m.rightRect.every((r) => r.left >= gapR - 0.5), { titleRight: m.titleRect.right, gapL, gapR, right: m.rightRect.map((r) => r.left) });
  check(`${scene.n} ${scene.name}: ${e.rows === 2 ? 'grows down by the command only' : 'one row, as tall as the housing'}`,
    m.second === (e.rows === 2) && Math.round(m.rowH) === GEO.notch_height && (e.rows === 2 ? m.band.height > GEO.notch_height : Math.round(m.band.height) === GEO.notch_height), m);
  check(`${scene.n} ${scene.name}: the window is the band (${last?.width}x${last?.height}), at most 560 px`,
    !!last && last.width <= 560 && last.width === Math.ceil(m.band.width) && last.height === Math.ceil(m.band.height), { last, band: m.band });
  check(`${scene.n} ${scene.name}: no page errors`, errors.length === 0, errors);

  const bandShot = scene.desktop
    ? await page.screenshot()
    : await page.screenshot({ clip: { x: view.width / 2 - 360, y: 0, width: 720, height: Math.ceil(m.band.height) + 40 } });
  await ctx.close();
  return { quietShot, bandShot };
}

/** Stack the shots (quiet pill above the band, as the earlier result pictures did) at `width` px. */
async function compose(browser, shots, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 100 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const imgs = shots.filter(Boolean).map((b) => `<img src="data:image/png;base64,${b.toString('base64')}">`).join('<div class="sep"></div>');
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:#eeeef3}img{display:block;width:${width}px;height:auto}.sep{height:${Math.round(width / 40)}px}</style><div id="c">${imgs}</div>`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  const buf = await (await page.$('#c')).screenshot();
  await ctx.close();
  return buf;
}

function pngWidth(path) {
  const b = readFileSync(path);
  return b.readUInt32BE(16);
}

const port = await freePort();
const vite = await startVite(port);
const browser = await chromium.launch();
try {
  for (const scene of SCENES) {
    const { quietShot, bandShot } = await shootScene(browser, `http://127.0.0.1:${port}`, scene);
    const refPath = REF ? join(REF, `ref-${scene.n}.png`) : null;
    const width = refPath && existsSync(refPath) ? pngWidth(refPath) : (scene.desktop ? 3024 : 1440);
    const out = await compose(browser, [quietShot, bandShot], width);
    writeFileSync(join(OUT, `result-${scene.n}.png`), out);
    console.log(`wrote result-${scene.n}.png (${width} px wide)`);
  }
} finally {
  await browser.close();
  vite.kill();
}
const failed = checks.filter((c) => !c.ok);
console.log(`${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
