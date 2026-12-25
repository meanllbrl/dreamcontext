#!/usr/bin/env node
/**
 * The app does not download again what it already holds (task "Uygulama elindekini tekrar
 * indirmez", plan yeniden-indirme-kok C8): the measured BEFORE/AFTER and the load gate's receipt.
 *
 *   npm run build && npm run verify:refetch-load                      # PHASE=after: thresholds, receipt
 *   DC_VERIFY_DIST=<a copied base build>/dist/index.js DC_VERIFY_PHASE=before npm run verify:refetch-load
 *   REAL=1 npm run verify:refetch-load                                # the installed app: GETs and tab clicks only
 *
 * THE FIXTURE (scratch HOME, always: nothing reads or writes the developer's ~/.claude*, real
 * vaults or a running app server): two registered vaults. `big` holds 1,000 tasks, 300 knowledge
 * notes (~5 MB), 100 theses, a 360 KB RELEASES.json, a whiteboard, 72 Studio screens and a chat;
 * `small` is nearly empty. A fake ~/.claude/projects holds 17,600 scratch folders (the bench
 * tools' leftovers) and 30 real ones; 150 new scratch folders appear every minute of the run. A
 * side client polls 20 unknown sessions (`session-stats?claudeId=`, the full-probe path) and
 * times /api/health once a second. `claude` is the inert stand-in of lib/super-scratch.mjs.
 *
 * WHAT IS MEASURED → tmp/verify-refetch-load/<PHASE>/numbers.json:
 *   idle     60 s idle per page (desktop 1440 px): Chat, Tasks, Insights, Whiteboard (its open
 *            board's rev apart), Studio (scrolled), Apps, the global AI Team, Threads: API requests
 *            per minute (WebSockets excluded), MB per minute, /api/changes per minute, and the
 *            requests that are neither /api/changes nor /api/health (a hub refresh with nothing
 *            changed is one of those)
 *   covered  Chat expanded over Studio and over Whiteboard, 30 s: requests to the page's own
 *            endpoints (must be 0); closing it brings the page back with the same canvas element,
 *            the same scroll and the same board rev
 *   open     click -> content (no loading skeleton): Studio, Whiteboard, Tasks, a hidden project
 *            tab brought forward, a project opened the first time; the phone's chat open
 *   server   /api/health from the side client p50/p95/max; the event-loop delay the server reads
 *            when DC_VERIFY=1 (after builds only)
 *   live     one row per kind: write (the CLI where it has a verb, else the file the CLI writes)
 *            -> the first request for that data the open page sends after it; one row written
 *            while the server answers 2 s late during the page's first load; the main Super's
 *            member poll keeps running with the window hidden (the dispatch class)
 *   phone    390 px (iPhone): 60 s idle in a chat and on the chats list
 * The bench tools' leftover folders (C9) are counted by tests/unit/bench-cleanup.test.ts.
 *
 * THRESHOLDS (the task's criteria) are enforced only when PHASE=after; then a passing run writes
 * eval/load-gate/RECEIPT.json ({ loadHash, verdict, measuredAt, numbers }: numbers only).
 * A row over its limit by a hair is measured once more by itself, not the whole run
 * (lib/second-measure.mjs); the receipt counts the rows judged by a second value.
 * THE TIME of a full run, about 16 min: ten idle rows of a minute each, and the pages settling
 * before them. The idle minutes are also the window the server's longest pause is looked for in,
 * so they are not run side by side.
 * REAL=1 never writes a receipt and never fails: it prints its table for the owner.
 * ENV: SECTIONS=idle,covered,open,live,phone (default all) · IDLE_S=60
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { chromium, devices } from 'playwright';
import { PHASE, distIndex, scratchDir, shotsDir } from './lib/measure.mjs';
import { freePort, startServer, superStandin } from './lib/super-scratch.mjs';
import { goPage } from './lib/shell-nav.mjs';
import { chatRow, chatShown, expand } from './lib/phone-shell.mjs';
import { recordRow, secondMeasure } from './lib/second-measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_INDEX = distIndex(REPO);
const REAL = process.env.REAL === '1';
const SCRATCH = scratchDir('dc-verify-refetch-load');
const HOME = join(SCRATCH, 'home');
const BIG = join(SCRATCH, 'big');
const SMALL = join(SCRATCH, 'small');
const OUT = shotsDir(REPO, REAL ? 'refetch-load-real' : 'refetch-load');
const AFTER = PHASE === 'after' && !REAL;
const SECTIONS = new Set((process.env.SECTIONS || 'idle,covered,open,live,phone').split(',').map((s) => s.trim()));
const IDLE_S = Number(process.env.IDLE_S || 60);
/** A diagnosis run: the server writes a V8 CPU profile here (never a receipt run's concern). */
const CPU_PROF = process.env.DC_VERIFY_CPU_PROF || '';
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const numbers = { phase: REAL ? 'real' : PHASE, dist: REAL ? null : DIST_INDEX, at: new Date().toISOString() };
const results = [];
/** The part being measured: what a second measure of its rows repeats. */
let part = null;
/** A threshold row: enforced only when AFTER, always recorded. `value` and `limit`: what a near miss is read from. */
const check = (name, ok, detail, value, limit) => {
  recordRow(results, { name, ok: !!ok, detail: detail === undefined ? '' : String(detail).slice(0, 400), part, ...(typeof value === 'number' ? { value, limit } : {}) });
  console.log(`  ${ok ? '✓' : (AFTER ? '✗' : '·')} ${name}${detail !== undefined ? ` (${String(detail).slice(0, 200)})` : ''}`);
};

// ─── the fixture ────────────────────────────────────────────────────────────────────────
const cli = (cwd, ...args) => spawnSync(process.execPath, [DIST_INDEX, ...args], { cwd, env: fixtureEnv(), encoding: 'utf-8', timeout: 120_000 });
function fixtureEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('DREAMCONTEXT_') && !/^ANTHROPIC_/.test(k)));
  return { ...env, HOME, PATH: [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':'), ...extra };
}
const ctxOf = (p) => join(p, '_dream_context');
const CHAT = { id: randomUUID(), title: 'Fixture chat' };
const BOARD = { slug: null };
const PROJECTS = join(HOME, '.claude', 'projects');
let scratchCount = 0;
/** One scratch folder the way the bench tools left them (`-private-var-…-memory-bench-shim-<n>`). */
function scratchFolder() {
  scratchCount += 1;
  mkdirSync(join(PROJECTS, `-private-var-folders-xx-T-memory-${scratchCount % 9 ? 'bench-shim' : 'eval-call'}-${scratchCount}`), { recursive: true });
}

function task(i) {
  const slug = `generated-task-${String(i).padStart(4, '0')}`;
  return [slug, `---\nid: task_gen${String(i).padStart(4, '0')}\nname: Generated task ${i}\ndescription: A task the refetch-load fixture generated.\npriority: medium\nurgency: medium\nstatus: ${['todo', 'in_progress', 'completed'][i % 3]}\ncreated_at: '2026-10-01'\nupdated_at: '2026-10-01'\ntags:\n  - 'kind:enhancement'\nparent_task: null\nrelated_feature: null\n---\n\n## Why\n\nFixture ${i}.\n\n## Acceptance Criteria\n\n- [ ] one\n- [x] two\n`];
}
const PARA = 'Okuma yolu tek kaynağa bağlanıyor; yazma yolu aynı kilide alınıyor ve testler tek gözlemle doğrulanıyor. ';
function knowledgeNote(i) {
  return `---\nname: fixture-note-${i}\ndescription: Fixture note ${i} of the refetch-load run.\ntags: [fixture]\ndate: '2026-10-01'\n---\n\n# Fixture note ${i}\n\n${PARA.repeat(150)}\n`;
}
function release(i) {
  return { id: `rel_${String(i).padStart(6, '0')}`, version: `0.${Math.floor(i / 10)}.${i % 10}`, date: '2026-10-01', summary: PARA.repeat(6), breaking: false, status: 'released', features: [], tasks: Array.from({ length: 8 }, (_, k) => `generated-task-${String(k).padStart(4, '0')}`), changelog: [] };
}
/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function writeChatTranscript() {
  const dir = join(PROJECTS, BIG.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    const base = { uuid: `u-${i}-${CHAT.id.slice(0, 8)}`, timestamp: new Date(Date.parse('2026-10-01T10:00:00Z') + i * 30_000).toISOString(), cwd: BIG, sessionId: CHAT.id, version: '2.1.220', isSidechain: false };
    lines.push(JSON.stringify(i % 2
      ? { ...base, type: 'assistant', message: { id: `msg_${i}`, role: 'assistant', model: 'claude-opus-4-1', content: [{ type: 'text', text: `Tur ${i}: ${PARA}` }], usage: { input_tokens: 10, output_tokens: 10 } } }
      : { ...base, type: 'user', message: { role: 'user', content: [{ type: 'text', text: i === 0 ? CHAT.title : `Tur ${i}: devam.` }] } }));
  }
  writeFileSync(join(dir, `${CHAT.id}.jsonl`), `${lines.join('\n')}\n`);
}

async function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJECTS, join(ctxOf(BIG), 'state'), join(ctxOf(BIG), 'knowledge'), join(ctxOf(BIG), 'theses'), join(ctxOf(BIG), 'core'), join(ctxOf(SMALL), 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, titleMigrated: true, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true }));
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'new', drawerOpen: true, drawerExpanded: ['big', 'small'], projectOrder: ['big', 'small'], lastVault: 'big' }));
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: DIST_INDEX }));
  chmodSync(bin, 0o755);
  const st = join(ctxOf(BIG), 'state');
  for (const [slug, body] of Array.from({ length: 1000 }, (_, i) => task(i))) writeFileSync(join(st, `${slug}.md`), body);
  for (let i = 0; i < 300; i += 1) writeFileSync(join(ctxOf(BIG), 'knowledge', `fixture-note-${i}.md`), knowledgeNote(i));
  for (let i = 0; i < 100; i += 1) writeFileSync(join(ctxOf(BIG), 'theses', `fixture-thesis-${i}.md`), `---\nid: th_${i}\nclaim: Fixture claim ${i}\nstatus: open\nconfidence: 0.5\ncreated: '2026-10-01'\nupdated: '2026-10-01'\n---\n\n${PARA.repeat(3)}\n`);
  const rel = [];
  for (let i = 0; JSON.stringify(rel).length < 360 * 1024; i += 1) rel.push(release(i));
  writeFileSync(join(ctxOf(BIG), 'core', 'RELEASES.json'), `${JSON.stringify(rel, null, 2)}\n`);
  writeFileSync(join(st, '.agent-sessions.json'), JSON.stringify({ activePane: 0, sessions: [{ title: CHAT.title, kind: 'chat', bypass: false, minimized: false, size: 1, sessionId: CHAT.id, pane: 0, active: true }] }, null, 2));
  for (const p of [BIG, SMALL]) spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: p });
  for (const [name, p] of [['big', BIG], ['small', SMALL]]) {
    const r = cli(p, 'vaults', 'add', name, p);
    if (r.status !== 0) throw new Error(`vaults add ${name}: ${r.stderr || r.stdout}`);
  }
  const wb = cli(BIG, 'whiteboard', 'create', 'Fixture board');
  BOARD.slug = (wb.stdout.match(/[a-z0-9][a-z0-9-]*[a-z0-9]/g) || []).find((s) => s.startsWith('fixture-board')) || 'fixture-board';
  const png = join(SCRATCH, 'screen.png');
  writeFileSync(png, PNG);
  // 72 Studio screens, six CLI calls at a time.
  for (let i = 0; i < 72; i += 6) {
    await Promise.all(Array.from({ length: 6 }, (_, k) => new Promise((res) => {
      const c = spawn(process.execPath, [DIST_INDEX, 'studio', 'add', `Screen ${i + k + 1}`, '--kind', 'image', '--import', png], { cwd: BIG, env: fixtureEnv(), stdio: 'ignore' });
      c.on('exit', res); c.on('error', res);
    })));
  }
  writeChatTranscript();
  for (let i = 0; i < 30; i += 1) {
    const d = join(PROJECTS, `-Users-fixture-real-${i}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `${randomUUID()}.jsonl`), '{}\n');
  }
  for (let i = 0; i < 17_600; i += 1) scratchFolder();
}

// ─── the side client: 20 polling sessions, /api/health timed, 150 new folders a minute ────
function sideClient(base) {
  const ids = Array.from({ length: 20 }, () => randomUUID());
  const health = [];
  let stop = false;
  const loopHealth = async () => {
    while (!stop) {
      const t = performance.now();
      try { await (await fetch(`${base}/api/health`)).arrayBuffer(); health.push(performance.now() - t); } catch { /* down */ }
      await sleep(1000);
    }
  };
  const loopSession = async (id, offset) => {
    await sleep(offset);
    while (!stop) {
      try { await (await fetch(`${base}/api/agent/session-stats?claudeId=${id}`)).arrayBuffer(); } catch { /* down */ }
      await sleep(3000);
    }
  };
  const grow = REAL ? null : setInterval(() => scratchFolder(), 400);
  const all = [loopHealth(), ...ids.map((id, i) => loopSession(id, i * 150))];
  return {
    health,
    async stop() { stop = true; if (grow) clearInterval(grow); await Promise.allSettled(all); },
  };
}
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 10) / 10 : null; };

// ─── in-page helpers ────────────────────────────────────────────────────────────────────
const PROBE = `(() => {
  window.__vis = (sel) => [...document.querySelectorAll(sel)].some((el) => { const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4; });
  window.__ready = () => { const i = document.querySelector('.project-instance:not([hidden])'); return !!i && !i.querySelector('[data-testid="loading-skeleton"]'); };
  try { localStorage.setItem('dc.announcements.seen', '9999'); } catch {}
})();`;

/** Every /api request with its start, path and response body size. */
function recorder(page) {
  const log = [];
  page.on('request', (r) => {
    if (r.resourceType() === 'websocket') return;
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/')) return;
    const row = { t: Date.now(), path: u.pathname, search: u.search, bytes: 0 };
    log.push(row);
    r.response().then(async () => {
      const s = await r.sizes().catch(() => null);
      if (s) row.bytes = (s.responseBodySize || 0) + (s.responseHeadersSize || 0);
      if (process.env.DC_VERIFY_TIMELINE && u.pathname === '/api/changes') row.body = await (await r.response())?.json().catch(() => null);
    }).catch(() => {});
  });
  return {
    since: (t0, t1 = Date.now(), f = () => true) => log.filter((x) => x.t >= t0 && x.t < t1 && f(x)),
    firstAfter: (t0, f = () => true) => log.find((x) => x.t >= t0 && f(x)) || null,
  };
}
const byPath = (xs) => xs.reduce((o, x) => { o[x.path] = (o[x.path] || 0) + 1; return o; }, {});
const BOARD_REV = /^\/api\/whiteboards\/[^/]+\/rev$/;
const isChanges = (x) => x.path === '/api/changes';
const isHealth = (x) => x.path === '/api/health';

async function readyAfter(page, t0, timeout = 15_000, extra = null) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const ok = await page.evaluate((sel) => window.__ready() && (!sel || window.__vis(sel)), extra).catch(() => false);
    if (ok) return Date.now() - t0;
    await sleep(25);
  }
  return null;
}

/** Idle `secs` seconds on whatever is shown: the row's numbers. */
async function idleRow(page, reqs, name, secs = IDLE_S, during = null) {
  await sleep(5_000);
  const t0 = Date.now();
  if (during) await during();
  const left = secs * 1000 - (Date.now() - t0);
  if (left > 0) await sleep(left);
  const xs = reqs.since(t0);
  await sleep(1500); // the last responses' sizes land
  const perMin = 60 / secs;
  const main = xs.filter((x) => !BOARD_REV.test(x.path));
  const row = {
    rpm: Math.round(main.length * perMin * 10) / 10,
    mbpm: Math.round(main.reduce((s, x) => s + x.bytes, 0) / MB * perMin * 1000) / 1000,
    changesPm: Math.round(main.filter(isChanges).length * perMin * 10) / 10,
    otherPm: Math.round(main.filter((x) => !isChanges(x) && !isHealth(x)).length * perMin * 10) / 10,
    boardRevPm: Math.round(xs.filter((x) => BOARD_REV.test(x.path)).length * perMin * 10) / 10,
    byPath: byPath(xs),
  };
  console.log(`      idle ${name}: ${row.rpm} req/min ${row.mbpm} MB/min changes ${row.changesPm}/min other ${row.otherPm}/min${row.boardRevPm ? ` boardRev ${row.boardRevPm}/min` : ''}`);
  console.log(`        ${JSON.stringify(row.byPath)}`);
  if (process.env.DC_VERIFY_TIMELINE) {
    const tl = {};
    for (const x of reqs.since(t0 - 6_000, t0 + secs * 1000)) if (!isChanges(x)) (tl[x.path + x.search] ||= []).push(Math.round((x.t - t0) / 100) / 10);
    console.log(`        timeline ${JSON.stringify(tl)}`);
    // Which change numbers moved between two answers (the hub's reasons to re-read).
    let prev = null;
    for (const x of reqs.since(t0 - 6_000, t0 + secs * 1000)) {
      if (!isChanges(x) || !x.body) continue;
      const flat = {};
      for (const [k, v] of Object.entries(x.body.global ?? {})) flat[`g:${k}`] = v;
      for (const [n, revs] of Object.entries(x.body.vaults ?? {})) for (const [k, v] of Object.entries(revs)) flat[`${n}:${k}`] = v;
      if (prev) {
        const moved = Object.keys(flat).filter((k) => k in prev && prev[k] !== flat[k]);
        const added = Object.keys(flat).filter((k) => !(k in prev));
        if (moved.length || added.length) console.log(`        changes @${Math.round((x.t - t0) / 100) / 10}s moved=${moved.join(',')} new=${added.join(',')} vaults=${x.search}`);
      }
      prev = flat;
    }
    // The files of the global `agents` kind written during this row (what moved it).
    const since = t0 - 12_000;
    const walk = (d) => { let out = []; try { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); out = out.concat(e.isDirectory() && !e.isSymbolicLink() ? walk(p) : [p]); try { const m = lstatSync(p).mtimeMs; if (m >= since) out.push(`${p.slice(HOME.length)}@${Math.round((m - t0) / 100) / 10}`); } catch {} } } catch {} return out.filter((x) => x.includes('@')); };
    const touched = ['global-team', 'agents', 'approved-texts'].flatMap((n) => walk(join(HOME, '.dreamcontext', n)));
    if (touched.length) console.log(`        written ${JSON.stringify(touched.slice(0, 40))}`);
  }
  return row;
}

const setFocused = (page) => page.evaluate(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); });
const setHidden = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.hasFocus = () => !h;
  if (h) window.dispatchEvent(new Event('blur'));
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

/** The sidebar in its chat mode (`sidebarMode`: Threads and project rows live only there). */
async function chatSidebar(page, row) {
  await page.locator('[data-testid="ns-tab-chat"]:visible').first().click().catch(() => {});
  for (let i = 0; i < 25 && !(await row.count()); i += 1) await sleep(200);
}

async function openPage(page, id) {
  if (id === 'chat') { await page.locator('[data-testid="ns-tab-chat"]:visible').first().click(); return; }
  if (id === 'team') { await page.evaluate(() => window.dispatchEvent(new CustomEvent('dreamcontext-manage-members', { detail: { section: 'global' } }))); return; }
  if (id === 'threads') {
    // The same door threads-faz1.mjs uses: the drawer's Threads row, the drawer opened first.
    // The sidebar draws it (and the project rows) only in its chat mode: the Chat page first.
    const row = page.locator('[data-testid="drawer-threads"]:visible').first();
    if (!(await row.count())) await chatSidebar(page, row);
    if (!(await row.count())) {
      await page.locator('[data-testid="ns-drawer-toggle"]:visible').first().click().catch(() => {});
      for (let i = 0; i < 40 && !(await row.count()); i += 1) await sleep(200);
    }
    await row.click({ timeout: 15_000 });
    await page.locator('[data-testid="threads-window"]:visible').first().waitFor({ timeout: 15_000 }).catch(() => {});
    return;
  }
  if (id === 'knowledge') {
    try { await goPage(page, 'knowledge', /Knowledge/, 8000); } catch {
      const u = new URL(page.url()); u.searchParams.set('page', 'knowledge');
      await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
    }
    return;
  }
  await goPage(page, id, null, 20_000);
}
const CONTENT = { whiteboards: 'canvas.excalidraw__canvas', design: null, tasks: null };

async function openBoard(page, reqs = null) {
  await openPage(page, 'whiteboards');
  await sleep(1500);
  if (!(await page.evaluate(() => window.__vis('canvas.excalidraw__canvas')).catch(() => false))) {
    await page.locator('.wbx-row, [data-testid="wb-gallery-card"]').first().click({ timeout: 10_000 }).catch(() => {});
  }
  await readyAfter(page, Date.now(), 20_000, 'canvas.excalidraw__canvas');
  if (reqs) {
    await sleep(2500);
    const rev = reqs.since(0).filter((x) => BOARD_REV.test(x.path)).pop();
    if (rev) BOARD.slug = decodeURIComponent(rev.path.split('/')[3]);
  }
}

async function newDesktop(browser, base, vault = 'big') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript(PROBE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource|ERR_ABORTED/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  const reqs = recorder(page);
  await page.goto(`${base}/?vault=${vault}`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="ns-tab-chat"]').first().waitFor({ timeout: 60_000 });
  await sleep(4000);
  for (let i = 0; i < 2; i += 1) { await page.keyboard.press('Escape'); await sleep(200); }
  await setFocused(page);
  return { ctx, page, reqs, errors };
}

// ─── sections ───────────────────────────────────────────────────────────────────────────
async function sectionIdle(browser, base, again = null) {
  const { ctx, page, reqs, errors } = await newDesktop(browser, base);
  numbers.idle ??= {};
  const all = REAL ? ['chat', 'tasks', 'lab', 'whiteboards', 'design', 'apps'] : ['chat', 'tasks', 'lab', 'whiteboards', 'design', 'apps', 'team', 'threads'];
  // DC_VERIFY_PAGES narrows a diagnosis run (never a receipt: SECTIONS is not full then either).
  const only = again ?? (process.env.DC_VERIFY_PAGES ? new Set(process.env.DC_VERIFY_PAGES.split(',')) : null);
  const pages = only ? all.filter((p) => only.has(p)) : all;
  for (const id of pages) {
    try {
      if (id === 'whiteboards') await openBoard(page, reqs); else await openPage(page, id);
      await readyAfter(page, Date.now(), 20_000, CONTENT[id] ?? null);
      if (!REAL && ['tasks', 'whiteboards', 'design'].includes(id)) await page.screenshot({ path: join(OUT, `${id}-1440.png`) });
      const scroll = id === 'design' ? async () => {
        for (let k = 0; k < 6; k += 1) { await page.mouse.move(720, 500); await page.mouse.wheel(0, 600); await sleep(1500); }
      } : null;
      numbers.idle[id] = await idleRow(page, reqs, id, IDLE_S, scroll);
    } catch (e) { console.log(`      idle ${id}: could not open (${e.message.split('\n')[0]})`); numbers.idle[id] = null; }
    if (id === 'chat' || id === 'team' || id === 'threads') { await page.keyboard.press('Escape').catch(() => {}); await sleep(500); }
  }
  for (const id of pages) {
    const r = numbers.idle[id];
    part = `idle:${id}`;
    if (!r) { check(`idle ${id}: measured`, false, 'page did not open'); continue; }
    check(`idle ${id}: <= 20 requests/min`, r.rpm <= 20, `${r.rpm}/min`, r.rpm, 20);
    check(`idle ${id}: <= 0.1 MB/min`, r.mbpm <= 0.1, `${r.mbpm} MB/min`, r.mbpm, 0.1);
    if (AFTER) check(`idle ${id}: /api/changes <= 12/min`, r.changesPm <= 12, `${r.changesPm}/min`, r.changesPm, 12);
  }
  numbers.idleErrors = errors.length;
  if (errors.length) console.log(`      console errors: ${JSON.stringify(errors.slice(0, 5))}`);
  await ctx.close();
}

async function sectionCovered(browser, base, again = null) {
  const { ctx, page, reqs, errors } = await newDesktop(browser, base);
  numbers.covered ??= {};
  const own = { design: /^\/api\/(studio|design)\b/, whiteboards: /^\/api\/(whiteboards|design)\b/ };
  for (const id of ['design', 'whiteboards'].filter((x) => !again || again.has(x))) {
    part = `covered:${id}`;
    try {
      if (id === 'whiteboards') await openBoard(page, reqs); else await openPage(page, id);
      await readyAfter(page, Date.now(), 20_000, CONTENT[id] ?? null);
      await sleep(3000);
      const before = await page.evaluate(() => {
        const c = document.querySelector('.project-instance:not([hidden]) canvas.excalidraw__canvas');
        if (c) c.dataset.refetchMark = 'kept';
        const s = document.querySelector('.project-instance:not([hidden]) .shell-main, .project-instance:not([hidden])');
        return { scroll: s ? s.scrollTop : 0 };
      });
      const revBefore = id === 'whiteboards' && BOARD.slug ? await fetchRev(base, BOARD.slug) : null;
      await page.locator('[data-testid="ns-tab-chat"]:visible').first().click();
      await sleep(2000);
      const t0 = Date.now(); await sleep(30_000);
      const hits = reqs.since(t0, Date.now(), (x) => own[id].test(x.path));
      const closeAt = Date.now();
      await page.locator(`[data-testid="ns-tab-${id}"]:visible`).first().click();
      const back = await readyAfter(page, closeAt, 5000, CONTENT[id] ?? null);
      await sleep(1500);
      const after = await page.evaluate(() => {
        const c = document.querySelector('.project-instance:not([hidden]) canvas.excalidraw__canvas');
        const s = document.querySelector('.project-instance:not([hidden]) .shell-main, .project-instance:not([hidden])');
        return { kept: c ? c.dataset.refetchMark === 'kept' : null, scroll: s ? s.scrollTop : 0 };
      });
      const revAfter = id === 'whiteboards' && BOARD.slug ? await fetchRev(base, BOARD.slug) : null;
      if (id === 'whiteboards') await page.screenshot({ path: join(OUT, 'whiteboards-after-chat-1440.png') });
      numbers.covered[id] = { requests30s: hits.length, byPath: byPath(hits), backMs: back, canvasKept: after.kept, scrollSame: after.scroll === before.scroll, revSame: revBefore === revAfter };
      console.log(`      covered ${id}: ${JSON.stringify(numbers.covered[id])}`);
      check(`covered ${id}: 0 requests to its own endpoints under the chat`, hits.length === 0, JSON.stringify(byPath(hits)));
      check(`covered ${id}: back and current <= 1 s after the chat closes`, back !== null && back <= 1000, `${back} ms`, back, 1000);
      check(`covered ${id}: same scroll`, after.scroll === before.scroll, `${before.scroll} -> ${after.scroll}`);
      if (id === 'whiteboards') check('covered whiteboards: same canvas and board rev', after.kept === true && revBefore === revAfter, `kept=${after.kept} rev ${revBefore} -> ${revAfter}`);
    } catch (e) { console.log(`      covered ${id}: ${e.message.split('\n')[0]}`); check(`covered ${id}: measured`, false, e.message.split('\n')[0]); }
  }
  numbers.coveredErrors = errors.length;
  await ctx.close();
}
async function fetchRev(base, slug) {
  try { return (await (await fetch(`${base}/api/whiteboards/${slug}/rev`, { headers: { 'x-dreamcontext-vault': 'big' } })).json()).rev ?? null; } catch { return null; }
}

async function sectionOpen(browser, base) {
  const { ctx, page, errors } = await newDesktop(browser, base);
  part = 'open';
  numbers.open = {};
  const timeTab = async (id, sel) => {
    await openPage(page, 'chat'); await sleep(800); await page.keyboard.press('Escape').catch(() => {});
    await openPage(page, id === 'tasks' ? 'apps' : 'tasks'); await readyAfter(page, Date.now(), 20_000); await sleep(1500);
    const t0 = Date.now();
    await page.locator(`[data-testid="ns-tab-${id}"]:visible`).first().click();
    return readyAfter(page, t0, 15_000, sel);
  };
  for (const [id, sel] of [['design', null], ['whiteboards', 'canvas.excalidraw__canvas'], ['tasks', null]]) {
    await timeTab(id, sel); // first visit warms the page
    const ms = await timeTab(id, sel);
    numbers.open[id] = ms;
    check(`open ${id}: click -> content <= 500 ms`, ms !== null && ms <= 500, `${ms} ms`, ms, 500);
  }
  // A project opened the first time, then brought forward again after it sat hidden.
  // The page's sidebar (a page, not Chat) opens a project with its row; in Chat the same row only
  // folds the project's chats (`drawer-project-row`), so it is never the door here.
  const projectRow = (name) => page.locator(`[data-drawer-project="${name}"] [data-testid="sidebar-project-row"]`).first();
  const row = projectRow('small');
  try {
    if (!(await row.isVisible().catch(() => false))) {
      await page.locator('[data-testid="ns-drawer-toggle"]:visible').first().click().catch(() => {});
      await row.waitFor({ state: 'visible', timeout: 10_000 });
    }
    const t0 = Date.now();
    await row.click({ timeout: 10_000 });
    await page.waitForFunction(() => document.querySelectorAll('.project-instance').length >= 2, null, { timeout: 10_000 }).catch(() => {});
    const first = await readyAfter(page, t0, 10_000);
    numbers.open.firstProject = first;
    check('open a project the first time <= 1.5 s', first !== null && first <= 1500, `${first} ms`, first, 1500);
    await projectRow('big').click();
    await sleep(16_000);
    const t1 = Date.now();
    await row.click();
    const hidden = await readyAfter(page, t1, 10_000);
    numbers.open.hiddenTab = hidden;
    check('bring a hidden project forward <= 500 ms', hidden !== null && hidden <= 500, `${hidden} ms`, hidden, 500);
  } catch (e) { check('open: project rows', false, e.message.split('\n')[0]); }
  numbers.openErrors = errors.length;
  await ctx.close();
}

/** One liveness row: `write()` then the first request matching `re` the page sends after it. */
async function liveRow(page, reqs, name, write, re, limitMs = 6000) {
  await sleep(2500);
  let t0 = Date.now();
  try { await write(); } catch (e) { console.log(`      live ${name}: write failed (${e.message})`); numbers.live[name] = null; check(`live ${name}: seen <= ${limitMs / 1000} s`, false, 'write failed'); return; }
  t0 = Date.now();
  const end = t0 + 25_000;
  let hit = null;
  while (Date.now() < end && !(hit = reqs.firstAfter(t0, (x) => re.test(x.path)))) await sleep(50);
  const ms = hit ? hit.t - t0 : null;
  numbers.live[name] = ms;
  check(`live ${name}: seen <= ${limitMs / 1000} s`, ms !== null && ms <= limitMs, ms === null ? 'not seen in 25 s' : `${ms} ms`, ms, limitMs);
}
const touch = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body ?? `${Date.now()}\n`); };
const okCli = (cwd, ...a) => { const r = cli(cwd, ...a); if (r.status !== 0) throw new Error((r.stderr || r.stdout).split('\n')[0]); return r; };

async function sectionLive(browser, base) {
  part = 'live';
  numbers.live ??= {};
  const { ctx, page, reqs } = await newDesktop(browser, base);
  const C = ctxOf(BIG);
  const go = async (id) => { if (id === 'whiteboards') await openBoard(page, reqs); else await openPage(page, id); await readyAfter(page, Date.now(), 15_000); await sleep(2000); };
  try {
    await go('tasks');
    await liveRow(page, reqs, 'task created (CLI)', () => okCli(BIG, 'tasks', 'create', `Live task ${Date.now()}`, '-w', 'refetch-load liveness row'), /^\/api\/tasks$/);
    await liveRow(page, reqs, 'team pull (rename into state/)', () => { const p = join(C, 'state', 'generated-task-0001.md'); const tmp = join(C, 'state', '.pull.tmp'); writeFileSync(tmp, task(1)[1].replace('Fixture 1.', 'Pulled.')); renameSync(tmp, p); }, /^\/api\/tasks$/);
    await liveRow(page, reqs, 'release added', () => { const p = join(C, 'core', 'RELEASES.json'); const r = JSON.parse(readFileSync(p, 'utf-8')); r.unshift(release(99_999)); writeFileSync(p, JSON.stringify(r, null, 2)); }, /^\/api\/releases/);
    await liveRow(page, reqs, 'automation record', () => touch(join(C, 'automations', 'live-fixture.json'), '{}\n'), /^\/api\/(automations|agents)/);
    await go('knowledge');
    await liveRow(page, reqs, 'knowledge edited', () => touch(join(C, 'knowledge', 'fixture-note-3.md'), knowledgeNote(3).replace('# Fixture', '# Edited fixture')), /^\/api\/knowledge$/);
    await go('lab');
    await liveRow(page, reqs, 'thesis changed in place', () => touch(join(C, 'theses', 'fixture-thesis-2.md'), readFileSync(join(C, 'theses', 'fixture-thesis-2.md'), 'utf-8').replace('confidence: 0.5', 'confidence: 0.6')), /^\/api\/(theses|lab)/);
    await go('whiteboards');
    await liveRow(page, reqs, 'board comment (CLI)', () => okCli(BIG, 'whiteboard', 'comments', 'add', BOARD.slug, 'Live comment', '--x', '10', '--y', '10'), /^\/api\/whiteboards\/[^/]+\/comments/);
    await go('design');
    await liveRow(page, reqs, 'Studio asset added (CLI)', () => okCli(BIG, 'studio', 'add', `Live screen ${Date.now()}`, '--kind', 'image', '--import', join(SCRATCH, 'screen.png')), /^\/api\/studio/);
    await go('apps');
    await liveRow(page, reqs, 'App request', () => touch(join(C, 'apps', 'live-fixture', 'request.json'), '{}\n'), /^\/api\/apps/);
    await openPage(page, 'chat'); await sleep(2000);
    await liveRow(page, reqs, 'Super record changed', () => touch(join(C, 'state', '.super', 'live-fixture.json'), '{}\n'), /^\/api\/(super|agent\/super-questions|agent\/super-stage|agent\/sessions|agent\/live-chats)/);
    await liveRow(page, reqs, 'new live chat (sessions file)', () => { const p = join(C, 'state', '.agent-sessions.json'); const s = JSON.parse(readFileSync(p, 'utf-8')); s.sessions.push({ title: 'Live chat', kind: 'chat', bypass: false, minimized: true, size: 1, sessionId: randomUUID(), pane: 1, active: false }); writeFileSync(p, JSON.stringify(s, null, 2)); }, /^\/api\/agent\/(sessions|live-chats)/);
    await page.keyboard.press('Escape').catch(() => {});
    await openPage(page, 'team'); await sleep(3000);
    await liveRow(page, reqs, 'global agent added', () => touch(join(HOME, '.dreamcontext', 'global-team', 'live-fixture.json'), '{}\n'), /^\/api\/(agents|launcher\/global-agents|automations|global-team)/);
    await page.keyboard.press('Escape').catch(() => {});
    await openPage(page, 'threads'); await sleep(3000);
    await liveRow(page, reqs, 'Threads post in the project', () => touch(join(C, 'automations', 'posts', '_super', `2026-12-10-live.md`), '# posts\n'), /^\/api\/threads/);
    await liveRow(page, reqs, "a global member's Threads post", () => touch(join(HOME, '.dreamcontext', 'agents', 'scout', 'projects', 'big', 'posts', 'scout', '2026-12-10-live.md'), '# posts\n'), /^\/api\/threads/);
  } catch (e) { console.log(`      live: aborted (${e.message.split('\n')[0]})`); }

  // The dispatch class: the main Super's member poll keeps running with the window hidden.
  try {
    await page.keyboard.press('Escape').catch(() => {});
    await openPage(page, 'chat'); await sleep(3000);
    await setHidden(page, true);
    const h0 = Date.now(); await sleep(40_000);
    const polls = reqs.since(h0, Date.now(), (x) => x.path === '/api/agent/sessions' && /summary=1/.test(x.search));
    const gaps = polls.map((x, i) => (i ? x.t - polls[i - 1].t : x.t - h0));
    numbers.live.dispatchHiddenPolls = polls.length;
    check('dispatch: the member poll runs with the window hidden, every <= 20 s', polls.length >= 2 && Math.max(...gaps) <= 20_000, `${polls.length} polls, gaps ${JSON.stringify(gaps)}`, polls.length >= 2 ? Math.max(...gaps) : null, 20_000);
    await setHidden(page, false);
  } catch (e) { check('dispatch: measured', false, e.message.split('\n')[0]); }
  await ctx.close();

  // A write while the page's first load is 2 s late on the server side.
  try {
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx2.addInitScript(PROBE);
    const p2 = await ctx2.newPage();
    const r2 = recorder(p2);
    let slow = true;
    await p2.route('**/api/**', async (route) => { if (slow) await sleep(2000); await route.continue().catch(() => {}); });
    const g0 = Date.now();
    let writeDone = null;
    await p2.goto(`${base}/?vault=big&page=tasks`, { waitUntil: 'domcontentloaded' });
    await sleep(800);
    await liveRow(p2, r2, 'write during a 2 s late first load', () => { okCli(BIG, 'tasks', 'create', `Late load task ${Date.now()}`, '-w', 'refetch-load late-load row'); writeDone = Date.now() - g0; setTimeout(() => { slow = false; }, 3000); }, /^\/api\/tasks$/);
    // Diagnosis only (never a threshold): every request of that page, ms after its goto.
    if (process.env.DC_VERIFY_TRACE) console.log(`      late-load trace (write done at ${writeDone} ms): ${r2.since(0).map((x) => `${x.t - g0}:${x.path}`).join(' ')}`);
    await ctx2.close();
  } catch (e) { check('live late first load: measured', false, e.message.split('\n')[0]); }
}

async function sectionPhone(browser, base) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(PROBE);
  // The phone as Mac mode serves it (the surface meta the tunnel page carries, as
  // phone-chat-edges.mjs sets it): a plain 390 px window is not the phone and reads no live list.
  await ctx.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.querySelector('meta[name="dreamcontext-surface"]')) return;
      const m = document.createElement('meta'); m.name = 'dreamcontext-surface'; m.content = 'mac'; document.head.appendChild(m);
    });
  });
  const page = await ctx.newPage();
  const reqs = recorder(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));
  part = 'phone';
  numbers.phone = {};
  try {
    await page.goto(`${base}/?vault=big`, { waitUntil: 'domcontentloaded' });
    await sleep(8000);
    numbers.phone.list = await idleRow(page, reqs, 'phone chats list');
    await page.screenshot({ path: join(OUT, 'phone-list-390.png') });
    await expand(page, 'big');
    const row = chatRow(page, 'big', CHAT.title).first();
    await row.waitFor({ state: 'visible', timeout: 15_000 });
    const t0 = Date.now();
    await row.click();
    let shown = null;
    for (const end = Date.now() + 10_000; Date.now() < end;) {
      // The phone's own chat header (the glass shell) or the mobile surface, with the last turn drawn.
      const open = (await page.locator('[data-testid="pg-nav-header"]:visible').count().catch(() => 0)) > 0 || (await chatShown(page));
      if (open && (await page.getByText('Tur 39', { exact: false }).first().isVisible().catch(() => false))) { shown = Date.now() - t0; break; }
      await sleep(25);
    }
    numbers.phone.chatOpenMs = shown;
    check('phone: chat opens <= 1 s', shown !== null && shown <= 1000, `${shown} ms`, shown, 1000);
    numbers.phone.chat = await idleRow(page, reqs, 'phone chat');
    await page.screenshot({ path: join(OUT, 'phone-chat-390.png') });
    if (!REAL) {
      // The second vault's Super record changes while the phone shows `big`.
      numbers.live = numbers.live || {};
      await liveRow(page, reqs, 'phone: the unseen second project\'s Super', () => touch(join(ctxOf(SMALL), 'state', '.super', 'members', 'live.json'), '{}\n'), /^\/api\/(agent\/live-chats|super|agent\/super-questions)/);
    }
  } catch (e) { console.log(`      phone: ${e.message.split('\n')[0]}`); }
  for (const k of ['list', 'chat']) {
    const r = numbers.phone[k];
    check(`phone ${k}: <= 15 requests/min`, r && r.rpm <= 15, r ? `${r.rpm}/min` : 'not measured', r?.rpm, 15);
    check(`phone ${k}: <= 0.1 MB/min`, r && r.mbpm <= 0.1, r ? `${r.mbpm} MB/min` : 'not measured', r?.mbpm, 0.1);
  }
  numbers.phoneErrors = errors.length;
  await ctx.close();
}

/**
 * The desktop pages under the side client's load, and the server's own rows over that whole time.
 * `idle` / `covered`: true = every page, a Set = only these (a second measure).
 */
async function desktopPart(browser, base, want) {
  side = sideClient(base);
  await fetch(`${base}/api/health?eventLoop=reset`).catch(() => {});
  if (want.idle) await sectionIdle(browser, base, want.idle === true ? null : want.idle);
  if (want.covered) await sectionCovered(browser, base, want.covered === true ? null : want.covered);
  if (want.open) await sectionOpen(browser, base);
  const loop = await fetch(`${base}/api/health`).then((r) => r.json()).then((j) => j.eventLoop ?? null).catch(() => null);
  await side.stop();
  if (!want.server) return;
  part = 'server';
  numbers.server = { healthP50: pct(side.health, 0.5), healthP95: pct(side.health, 0.95), healthMax: pct(side.health, 1), healthN: side.health.length, loopP95: loop?.p95Ms ?? null, loopMax: loop?.maxMs ?? null };
  console.log(`      server: ${JSON.stringify(numbers.server)}`);
  check('server: /api/health p95 <= 50 ms (20 polling sessions, 150 new folders/min)', numbers.server.healthP95 !== null && numbers.server.healthP95 <= 50, `${numbers.server.healthP95} ms`, numbers.server.healthP95, 50);
  if (AFTER) {
    check('server: event-loop delay p95 <= 50 ms', loop !== null && loop.p95Ms <= 50, `${loop?.p95Ms} ms`, loop?.p95Ms, 50);
    check('server: event-loop delay max <= 200 ms', loop !== null && loop.maxMs <= 200, `${loop?.maxMs} ms`, loop?.maxMs, 200);
  }
}

// ─── REAL=1: the installed app ──────────────────────────────────────────────────────────
async function realMain(browser) {
  const info = JSON.parse(readFileSync(join(homedir(), '.dreamcontext', 'desktop-server.json'), 'utf-8'));
  const base = `http://127.0.0.1:${info.port}`;
  const vaults = (process.env.REAL_VAULTS || 'dreamcontext,Tilki').split(',').map((s) => s.trim()).filter(Boolean);
  const side = sideClient(base);
  numbers.real = {};
  try {
    for (const v of vaults) {
      const { ctx, page, reqs } = await newDesktop(browser, base, v);
      numbers.real[v] = { idle: {}, open: {} };
      for (const id of ['chat', 'tasks', 'lab', 'whiteboards', 'design', 'apps']) {
        try {
          const t0 = Date.now();
          await openPage(page, id);
          numbers.real[v].open[id] = await readyAfter(page, t0, 30_000);
          numbers.real[v].idle[id] = await idleRow(page, reqs, `${v} ${id}`);
        } catch (e) { numbers.real[v].idle[id] = null; console.log(`      ${v} ${id}: ${e.message.split('\n')[0]}`); }
        if (id === 'chat') await page.keyboard.press('Escape').catch(() => {});
      }
      await ctx.close();
    }
  } finally { await side.stop(); }
  const h = side.health.slice(0, 45);
  numbers.real.health45 = { p50: pct(h, 0.5), p90: pct(h, 0.9), max: pct(h, 1), n: h.length };
  console.log('\n[refetch-load REAL] page | req/min | MB/min | open ms');
  for (const [v, r] of Object.entries(numbers.real)) {
    if (!r.idle) continue;
    for (const [id, row] of Object.entries(r.idle)) console.log(`  ${v} ${id.padEnd(12)} ${row ? String(row.rpm).padStart(6) : '     -'} ${row ? String(row.mbpm).padStart(7) : '      -'} ${String(r.open[id] ?? '-').padStart(6)}`);
  }
  console.log(`  /api/health (45 samples, ms): p50 ${numbers.real.health45.p50} p90 ${numbers.real.health45.p90} max ${numbers.real.health45.max}`);
}

// ─── the receipt ────────────────────────────────────────────────────────────────────────
function receiptNumbers() {
  const n = {};
  const put = (k, v) => { if (typeof v === 'number' && Number.isFinite(v)) n[k] = v; };
  for (const [id, r] of Object.entries(numbers.idle || {})) if (r) { put(`idle.${id}.rpm`, r.rpm); put(`idle.${id}.mbpm`, r.mbpm); put(`idle.${id}.changes`, r.changesPm); }
  for (const [id, r] of Object.entries(numbers.covered || {})) if (r) put(`covered.${id}.requests`, r.requests30s);
  for (const [id, v] of Object.entries(numbers.open || {})) put(`open.${id.toLowerCase()}.ms`, v);
  if (numbers.server) for (const [k, v] of Object.entries(numbers.server)) put(`server.${k.toLowerCase()}`, v);
  if (numbers.phone) { put('phone.list.rpm', numbers.phone.list?.rpm); put('phone.chat.rpm', numbers.phone.chat?.rpm); put('phone.chat.open.ms', numbers.phone.chatOpenMs); }
  const live = Object.values(numbers.live || {}).filter((v) => typeof v === 'number');
  if (live.length) put('live.max.ms', Math.max(...live));
  put('checks.failed', results.filter((r) => !r.ok).length);
  put('checks.total', results.length);
  put('checks.remeasured', results.filter((r) => r.first !== undefined).length);
  put('run.full', 1); // only a full run writes a receipt (whyNotFull)
  return n;
}

/** Why this run cannot stand for the tree (null when it can): check-load-gate.mjs receiptBlocker. */
async function whyNotFull() {
  const { receiptBlocker } = await import('../check-load-gate.mjs');
  const { staleDist } = await import('./lib/preflight.mjs');
  if (process.env.DC_VERIFY_PAGES) return 'DC_VERIFY_PAGES narrows the idle pages';
  return receiptBlocker({ sections: SECTIONS, idleS: IDLE_S, distOverride: process.env.DC_VERIFY_DIST, stale: staleDist(REPO) });
}

// ─── main ───────────────────────────────────────────────────────────────────────────────
let server = null;
let side = null;
async function stopServer() {
  if (!server) return;
  server.kill('SIGTERM');
  await sleep(CPU_PROF ? 6000 : 800);
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  server = null;
}
let exitCode = 0;
try {
  console.log(`[refetch-load] phase=${numbers.phase} dist=${REAL ? '(installed app)' : DIST_INDEX}`);
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    if (REAL) await realMain(browser);
    else {
      console.log('      fixture …');
      await setupScratch();
      const boot = async () => {
        const port = await freePort();
        server = await startServer({ cli: DIST_INDEX, cwd: BIG, home: HOME, port, logFile: join(SCRATCH, 'server.log'), extraEnv: { DC_VERIFY: '1' }, nodeArgs: CPU_PROF ? ['--cpu-prof', `--cpu-prof-dir=${CPU_PROF}`] : [] });
        // The measurement starts once the transcript index is built (it sweeps 17,600 folders).
        await sleep(20_000);
        return `http://127.0.0.1:${port}`;
      };
      let base = await boot();
      const all = (n) => SECTIONS.has(n);
      await desktopPart(browser, base, { idle: all('idle'), covered: all('covered'), open: all('open'), server: true });
      if (SECTIONS.has('live')) await sectionLive(browser, base);
      if (SECTIONS.has('phone')) await sectionPhone(browser, base);
      const again = AFTER ? secondMeasure(results) : null;
      if (again) {
        console.log(`      over the limit by a hair, measured once more by itself: ${results.filter((r) => !r.ok).map((r) => `${r.name} (${r.detail})`).join('; ')}`);
        const ids = (kind) => { const x = again.filter((p) => p.startsWith(`${kind}:`)).map((p) => p.slice(kind.length + 1)); return x.length ? new Set(x) : false; };
        // The server's rows are a maximum over the whole desktop part: they repeat all of it, on a
        // server that starts again (a pause that comes once per start must be able to come again).
        const whole = again.includes('server');
        if (whole) { await stopServer(); base = await boot(); }
        const desktop = whole ? { idle: all('idle'), covered: all('covered'), open: all('open'), server: true } : { idle: ids('idle'), covered: ids('covered'), open: again.includes('open'), server: false };
        if (desktop.idle || desktop.covered || desktop.open) await desktopPart(browser, base, desktop);
        if (again.includes('live')) await sectionLive(browser, base);
        if (again.includes('phone')) await sectionPhone(browser, base);
      }
    }
  } finally { await browser.close(); }
} catch (e) {
  console.error(`[refetch-load] aborted: ${e.stack || e}`);
  exitCode = 2;
} finally {
  if (side) await side.stop().catch(() => {});
  await stopServer();
  spawnSync('pkill', ['-f', join(HOME, '.local', 'bin', 'claude')]);
  numbers.checks = results;
  writeFileSync(join(OUT, 'numbers.json'), `${JSON.stringify(numbers, null, 2)}\n`);
  console.log(`[refetch-load] numbers → ${join(OUT, 'numbers.json')}`);
}
const failed = results.filter((r) => !r.ok);
const notFull = AFTER && exitCode === 0 ? await whyNotFull() : null;
if (notFull) console.log(`[refetch-load] no receipt: ${notFull}`);
if (AFTER && exitCode === 0 && !notFull) {
  const { loadHash } = await import('../load-gate-hash.mjs');
  const receipt = { loadHash: loadHash(REPO), verdict: failed.length ? 'fail' : 'pass', measuredAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), numbers: receiptNumbers() };
  if (!failed.length) {
    mkdirSync(join(REPO, 'eval', 'load-gate'), { recursive: true });
    writeFileSync(join(REPO, 'eval', 'load-gate', 'RECEIPT.json'), `${JSON.stringify(receipt, null, 2)}\n`);
    console.log('[refetch-load] PASS: eval/load-gate/RECEIPT.json written; commit it with the change.');
  } else {
    console.log(`[refetch-load] ${failed.length} check(s) FAILED; no receipt written:`);
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    exitCode = 1;
  }
}
if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true });
process.exit(exitCode);
