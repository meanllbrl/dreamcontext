#!/usr/bin/env node
/**
 * A design an agent shows opens in Studio's viewer on its new and changed screens (task
 * design-ayri-sekme…, plan tasarimi-dogru-ac; owner 26 Dec, "Çizimdeki gibi yap"):
 *  - `super open studio <flow>/<screen> …` is one tab, with only those screens, no canvas;
 *  - a changed screen has its earlier look beside it at a 740 px panel, a new one is alone;
 *  - ›, Open in canvas, Open in Studio; a look writes no refetch loop; a plain board opens at its place;
 *  - the same card on a 390 px phone, with Before / After.
 *
 *   npm run build && node scripts/verify/design-card.mjs --from <project> [--out <dir>] [--only mac,window,desktop,dark,light,places,ios]
 *
 * `--from`: a project whose flow `ogrenciler-design` is COPIED into the scratch vault; the project
 * itself is only read. Real server from dist, scratch HOME, stand-in `claude`, loopback tunnel.
 * `ios` runs only when named: the iPhone Simulator's Safari over a real quick tunnel (ios-sim/README.md);
 * it boots $SIM_NAME (default iPhone 17) when it is shut down, and shuts it down again.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, devices } from 'playwright';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import * as sim from './ios-sim/sim.mjs';
import { drawerShown, openSuper } from './lib/phone-shell.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, readNd, reporter, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const { values: args } = parseArgs({ options: { from: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' } } });
if (!args.from) { console.error('--from <project> is needed'); process.exit(64); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-design-card-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(args.out ?? join(REPO, 'tmp', 'design-card'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const FLOW = 'ogrenciler-design';
const MASTER = 'paket-baslangici';
/** A second design whose screen got shorter: on the phone its Before scrolls and its After does not. */
const FLOW2 = 'indirim-design';
const { ok, summary, result } = reporter();
const cli = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: PROJ, env: cleanEnv(HOME), encoding: 'utf-8' });
const must = (what, r) => { if (r.status !== 0) throw new Error(`${what}: ${r.stderr || r.stdout}`); return r.stdout; };

/** Everything a turn opens goes through the real CLI, as a Super does. */
const MAIN = `
  const t = text.trim();
  const show = (kind, ...a) => { const o = cli('super', 'open', ...a); const id = o.json?.container?.id ?? o.json?.containers?.[0]?.id ?? ''; const p = cli('super', 'present', id); report({ kind, id, status: o.status, out: o.out.slice(0, 1500), presented: p.status });
    // As Claude Code records it: the chat's tiles are read from the command and its answer.
    const call = randomUUID();
    const said = { role: 'assistant', content: [{ type: 'tool_use', id: call, name: 'Bash', input: { command: 'dreamcontext super open ' + a.join(' ') } }] };
    const got = { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text: o.out }] }] };
    row({ type: 'assistant', message: said }); out({ type: 'assistant', message: said });
    row({ type: 'user', message: got }); out({ type: 'user', message: got }); };
  if (/^TASARIM/.test(t)) { show('design', 'studio', '${FLOW}/${MASTER}:a-yeni', '${FLOW}/${MASTER}:a-devam', '${FLOW}/paket-ozeti'); return 'Paket ekle ekranlarını açtım.'; }
  if (/^YER/.test(t)) { show('place', 'whiteboard', 'yerler', '--at', t.split(/\\s+/)[1]); return 'Takvimi açtım.'; }
  if (/^BUTUN/.test(t)) { show('whole', 'whiteboard', 'eski-tahta'); return 'Eski tahtayı açtım.'; }
  if (/^IKI/.test(t)) { show('two', 'studio', '${FLOW}/${MASTER}:a-yeni', '${FLOW}/${MASTER}:a-devam'); return 'İki ekranı açtım.'; }
  if (/^UZUN/.test(t)) { show('long', 'studio', '${FLOW2}/uzun-not'); return 'Kısalan ekranı açtım.'; }
  if (/^TAHTA/.test(t)) { show('board', 'whiteboard', 'yol-haritasi'); return 'Tahtayı açtım.'; }
  if (/^SATIR/.test(t)) return '![Tasarım](_dream_context/whiteboards/${FLOW}/${FLOW}.excalidraw.md#${MASTER}:a-yeni,${MASTER}:a-devam)\\n\\nDosyası: \`_dream_context/whiteboards/${FLOW}/${FLOW}.excalidraw.md\`';
  return 'Tamam.';
`;

/** A normal chat shows a board's own file with `present`. */
const CHILD = `
  if (/DOSYA/.test(text)) { const o = cli('present', '_dream_context/whiteboards/${FLOW}/${FLOW}.excalidraw.md'); report({ kind: 'file', status: o.status, out: o.out.slice(0, 1500) }); return 'Tasarımı açtım.'; }
  return 'Tamam.';
`;
/** The card a place is named by, on the board of places. */
let placeId = '';

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, '_dream_context', 'whiteboards'), OUT]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true }));
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN, child: CHILD }));
  chmodSync(bin, 0o755);
  // The design boards of the source project, copied: its flow and the boards that flow draws from.
  const src = join(resolve(args.from), '_dream_context', 'whiteboards');
  for (const slug of readdirSync(src)) {
    const file = join(src, slug, `${slug}.excalidraw.md`);
    if (existsSync(file) && /^"?kind"?: "?design/m.test(readFileSync(file, 'utf-8').slice(0, 1200))) cpSync(join(src, slug), join(PROJ, '_dream_context', 'whiteboards', slug), { recursive: true });
  }
  must('vaults add', cli('vaults', 'add', 'proj', PROJ));
  // The drawing's case: `a-yeni` and `a-devam` first look as today's app does, then as the proposal.
  const now = must('design show', cli('whiteboard', 'design', 'show', FLOW, MASTER, '--raw'));
  const was = now.replace(/data-v="([^"]*)"/g, (_m, list) => {
    const v = list.split(/\s+/).filter((x) => x !== 'a-yeni' && x !== 'a-devam');
    if (v.includes('bugun-yeni')) v.push('a-yeni');
    if (v.includes('bugun-devam')) v.push('a-devam');
    return `data-v="${v.join(' ')}"`;
  });
  const writeTo = (flow, name, html, ...more) => { const f = join(SCRATCH, `${name}.html`); writeFileSync(f, html); must(`design master ${name}`, cli('whiteboard', 'design', 'master', flow, name, '--file', f, ...more)); };
  const write = (...a) => writeTo(FLOW, ...a);
  write(MASTER, was);
  rmSync(join(PROJ, '_dream_context', 'whiteboards', FLOW, '.screen-versions', `${MASTER}.json`), { force: true });
  write(MASTER, now);
  write('paket-ozeti', `<script type="application/json" data-dc-master>{"level":"screen","size":[390,844]}</script><style>.po{width:390px;min-height:844px;padding:32px 20px;box-sizing:border-box;background:var(--bg);color:var(--text);font-family:var(--font-body)}.po h2{margin:0 0 20px}.po p{margin:0 0 12px;padding:16px;border:1px solid var(--border);border-radius:14px}</style><div class="po"><h2>Paket özeti</h2><p>Piyano 8 Ders</p><p>1. dersten başlar</p><p>16 Şub Salı biter</p></div>`, '--new');
  must('design use', cli('whiteboard', 'design', 'use', FLOW, 'paket-ozeti', '--theme', 'light,dark'));
  must('design screen', cli('design', 'screen', FLOW, 'paket-ozeti', '--title', 'Paket özeti'));
  const long = (h) => `<script type="application/json" data-dc-master>{"level":"screen","size":[390,844]}</script><style>.un{width:390px;min-height:844px;height:${h}px;padding:32px 20px;box-sizing:border-box;background:var(--bg);color:var(--text)}</style><div class="un"><h2>Uzun not</h2><p>${h}</p></div>`;
  writeTo(FLOW2, 'uzun-not', long(1800), '--new');
  must('design use 2', cli('whiteboard', 'design', 'use', FLOW2, 'uzun-not', '--theme', 'light,dark'));
  // An old screen, not one made just now: that would be New, with nothing before it.
  rmSync(join(PROJ, '_dream_context', 'whiteboards', FLOW2, '.screen-versions', 'uzun-not.json'), { force: true });
  writeTo(FLOW2, 'uzun-not', long(844));
  // A screen whose desktop layout alone changed.
  const wide = (text) => `<script type="application/json" data-dc-master>{"level":"screen","size":[1440,900]}</script><style>.gn{width:1440px;min-height:900px;padding:48px;box-sizing:border-box;background:var(--bg);color:var(--text)}</style><div class="gn"><h1>Genel bakış</h1><p>Bu ay</p><p>${text}</p></div>`;
  const layout = (text) => { const f = join(SCRATCH, 'genis.html'); writeFileSync(f, wide(text)); must('design master desktop', cli('design', 'master', FLOW2, 'genis', '--device', 'desktop', '--file', f)); };
  writeTo(FLOW2, 'genis', long(844).replaceAll('Uzun not', 'Genel bakış'), '--new');
  must('design use 3', cli('whiteboard', 'design', 'use', FLOW2, 'genis', '--theme', 'light,dark'));
  layout('12 ders');
  for (const m of ['genis', 'genis-desktop']) { must(`design use ${m}`, m === 'genis' ? { status: 0 } : cli('whiteboard', 'design', 'use', FLOW2, m, '--theme', 'light,dark')); rmSync(join(PROJ, '_dream_context', 'whiteboards', FLOW2, '.screen-versions', `${m}.json`), { force: true }); }
  layout('14 ders');
  // A plain board far wider than the panel: an agent writes its last part at the far end.
  must('board', cli('whiteboard', 'create', 'Yol haritası'));
  const spec = (text, color) => { const f = join(SCRATCH, 'spec.json'); writeFileSync(f, JSON.stringify({ elements: [{ type: 'row', gap: 60, items: text.map((x) => ({ type: 'card', text: x, color, w: 240, h: 120 })) }] })); return f; };
  // Two cards far apart: one is opened by name. And a board nobody's write is known of.
  const far = join(SCRATCH, 'far.json');
  writeFileSync(far, JSON.stringify({ elements: [{ type: 'row', gap: 2600, items: ['Ödeme', 'Takvim'].map((x) => ({ type: 'card', text: x, color: 'blue', w: 240, h: 120 })) }] }));
  for (const [name, slug] of [['Yerler', 'yerler'], ['Eski tahta', 'eski-tahta']]) {
    must(name, cli('whiteboard', 'create', name));
    const { ids } = JSON.parse(must(`draw ${slug}`, cli('whiteboard', 'draw', slug, '--spec', far, '--at', '0,0', '--json')));
    if (slug === 'yerler') placeId = ids[2];
    rmSync(join(PROJ, '_dream_context', 'whiteboards', '.locks', 'last-write', `${slug}.json`), { force: true });
  }
  must('draw', cli('whiteboard', 'draw', 'yol-haritasi', '--spec', spec(['Ödeme', 'Takvim', 'Veli mesajı', 'Raporlar', 'Kurum'], 'blue'), '--at', '0,0'));
}

let n = 0;
const shot = async (page, name) => { n += 1; await page.waitForTimeout(700); const f = join(OUT, `${String(n).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: f }); console.log(`  shot ${f}`); };
const say = async (page, text) => { const c = page.locator('.chat-cmp-input:visible, textarea:visible').last(); await c.fill(text); await page.keyboard.press('Enter'); };
const reported = (page, kind) => until(page, async () => readNd(REPORTS).some((r) => r.kind === kind), 60_000);
const last = (kind) => readNd(REPORTS).filter((r) => r.kind === kind).at(-1);

/** Every drawn screen in view holds its page: a frame still loading is an empty device. */
async function painted(scope) {
  const frames = await scope.locator('.dsn-frame iframe:visible').elementHandles();
  if (!frames.length) return false;
  for (const f of frames) {
    const doc = await f.contentFrame();
    if (!(await doc?.evaluate(() => (document.body?.innerText ?? '').trim().length).catch(() => 0))) return false;
  }
  return true;
}
const paintedIn = async (page, what, scope) => { const t0 = Date.now(); const yes = await until(page, () => painted(scope), 20_000); ok(`${what}: every screen is drawn`, yes, `${Date.now() - t0} ms`); console.log(`    drawn after ${Date.now() - t0} ms`); };

/** The side panel at `want` px, by its divider. */
async function panelTo(page, want) {
  for (let i = 0; i < 4; i += 1) {
    const w = await page.locator('[data-testid="design-card"]:visible').first().evaluate((e) => e.getBoundingClientRect().width);
    if (Math.abs(w - want) < 3) break;
    const d = await page.locator('[role="separator"]:visible').last().boundingBox();
    if (!d) break;
    const x = d.x + d.width / 2;
    await page.mouse.move(x, d.y + 200); await page.mouse.down();
    await page.mouse.move(x - (want - w), d.y + 200, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(400);
  }
  return Math.round(await page.locator('[data-testid="design-card"]:visible').first().evaluate((e) => e.getBoundingClientRect().width));
}

let srv = null;
let browser = null;
const IOS = !!args.only?.split(',').includes('ios');
let iosProxy = null;
let iosTunnel = null;
/** The Simulator this run booted, to shut down at the end. */
let booted = null;
async function readySim() {
  const name = process.env.SIM_NAME || 'iPhone 17';
  const all = Object.values(JSON.parse(sim.simctl('list', 'devices', 'available', '-j').stdout).devices).flat();
  const d = all.find((x) => (process.env.SIM_UDID ? x.udid === process.env.SIM_UDID : x.name === name));
  if (!d) throw new Error(`no Simulator named "${name}"`);
  if (d.state !== 'Booted') { booted = d.udid; sim.simctl('boot', d.udid); }
  // Not spawnSync: the design is opened on the Mac while the phone starts.
  await new Promise((r) => { spawn('xcrun', ['simctl', 'bootstatus', d.udid], { stdio: 'ignore' }).on('exit', r); });
  sim.ensureCompanion(d.udid);
  return d.udid;
}
const errors = [];
try {
  const simReady = IOS ? readySim() : null;
  simReady?.catch(() => {}); // read where the lane awaits it
  setup();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY, extraEnv: { DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), ...(IOS ? { DREAMCONTEXT_VERIFY_REAL_TUNNEL: '1' } : { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' }) } });
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1680, height: 1089 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await markAnnouncementsSeen(ctx, base);
  await ctx.addInitScript(desktopShell(KEY));
  const page = await ctx.newPage();
  const watch = watchPage(page, 'mac');
  let changes = 0;
  page.on('request', (r) => { if (/\/api\/design\/(changes|state|seen)/.test(r.url())) changes += 1; });
  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'dark');
  await page.waitForTimeout(2500);
  ok('the Super opens', await toMainStage(page));
  await say(page, 'TASARIM');
  ok('the design was opened', await reported(page, 'design'), last('design')?.out);
  ok('super open answers 0', last('design')?.status === 0, last('design')?.out);
  const card = page.locator('[data-testid="design-card"]:visible').first();
  ok('the panel holds the viewer', await until(page, () => card.isVisible(), 30_000));
  if (!(await card.isVisible().catch(() => false))) await shot(page, 'debug');
  await say(page, 'UZUN');
  ok('the shortened screen was opened', await reported(page, 'long') && last('long')?.status === 0, last('long')?.out);
  // The card is on the stage: the Mac and the two phones look at it at the same time.
  const macLane = async () => {
  const width = await panelTo(page, 740);
  ok('the panel is 740 px', Math.abs(width - 740) <= 3, width);
  ok('no canvas is mounted', (await page.locator('.excalidraw:visible').count()) === 0);
  ok('the earlier look stands beside', await until(page, async () => (await card.getByTestId('dsn-beside').count()) >= 1, 20_000));
  ok('the changed places are outlined', await until(page, async () => (await card.getByTestId('dsn-changed-part').count()) >= 1, 15_000));
  ok('the marks: two Changed, one New', JSON.stringify(await card.getByTestId('dsn-mark').allInnerTexts()) === '["Changed","Changed","New"]', JSON.stringify(await card.getByTestId('dsn-mark').allInnerTexts()));
  ok('the tile under the answer says how many screens', await until(page, async () => (await page.locator('[data-testid="super-turn-card"]:visible').allInnerTexts()).some((x) => /3 screens/.test(x)), 15_000));
  await shot(page, 'mac-dark-changed');
  await card.screenshot({ path: join(OUT, 'panel-740-dark.png') });
  const before = changes;
  await page.waitForTimeout(5000);
  ok('looking asks nothing again and again', changes - before <= 3, `${changes - before} design requests in 5 s`);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(900);
  await page.mouse.click(5, 5);
  const pill = card.locator('.dsn-step-pill');
  const stepAt = async () => (await pill.locator('span').first().innerText()).replace(/\s+/g, '');
  const was = await stepAt();
  await pill.locator('button').last().click();
  ok('the step goes to the next screen', await until(page, async () => (await stepAt()) !== was, 10_000), `${was} -> ${await stepAt()}`);
  await page.waitForTimeout(1200);
  await card.screenshot({ path: join(OUT, 'panel-740-dark-next.png') });
  await applyTheme(page, 'light');
  await page.waitForTimeout(800);
  await card.screenshot({ path: join(OUT, 'panel-740-light.png') });
  await shot(page, 'mac-light');
  // A comment left in the panel is the same comment in Studio.
  const NOTE = 'Bu satır daha kısa olsun';
  const hasNote = async (scope) => {
    const pins = scope.locator('.std-pin:not(.std-pin--draft):visible');
    for (let i = 0; i < await pins.count(); i += 1) {
      await pins.nth(i).click({ timeout: 3000 }).catch(() => {});
      if (await until(page, async () => (await page.locator('[data-testid="std-thread-pop"]:visible').allInnerTexts()).some((x) => x.includes(NOTE)), 1500)) return true;
    }
    return false;
  };
  await card.getByTestId('dsn-comment').click();
  // The comments list opens beside the screen and moves it: click once it stands still.
  let spot = null;
  await until(page, async () => { const b = await card.getByTestId('dsn-overlay').boundingBox(); const still = !!b && !!spot && Math.abs(b.x - spot.x) + Math.abs(b.y - spot.y) + Math.abs(b.width - spot.width) < 1; spot = b; return still; }, 10_000);
  await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 3);
  await page.locator('[data-testid="std-composer"]:visible .chat-cmp-input').first().click({ timeout: 10_000 });
  await page.keyboard.type(NOTE);
  await page.keyboard.press('Enter');
  ok('the comment is posted from the panel', await until(page, async () => (await page.locator('[data-testid="std-composer"]:visible').count()) === 0, 10_000));
  ok('the panel shows the comment on its screen', await until(page, () => hasNote(card), 12_000));
  await card.screenshot({ path: join(OUT, 'panel-740-comment.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // The card at the window's full size: the same screens.
  await page.getByTestId('super-panel-tab-full').first().click();
  const full = page.locator('.fullscreen-overlay:visible').first();
  ok('full screen draws the same three screens in the viewer', await until(page, async () => (await full.getByTestId('design-card').count()) === 1 && /3$/.test((await full.locator('.dsn-step-pill span').first().innerText()).replace(/\s+/g, '')) && (await full.locator('.excalidraw').count()) === 0, 15_000));
  await paintedIn(page, 'full screen, light', full);
  await shot(page, 'mac-full-screen-light');
  await full.locator('.fullscreen-overlay-close').click();
  ok('closing full screen comes back to the card', await until(page, async () => (await full.count()) === 0 && await card.isVisible(), 10_000));
  // Studio at 1440 from the card.
  await page.setViewportSize({ width: 1440, height: 900 });
  await card.getByTestId('dsn-open-canvas').click();
  ok('Open in canvas goes to the board', await until(page, async () => (await page.locator('.excalidraw:visible').count()) > 0, 20_000));
  await page.getByTestId('ns-tab-chat').first().click();
  await toMainStage(page);
  ok('the card is still there', await until(page, () => card.isVisible(), 20_000));
  await card.getByTestId('dsn-open-studio').click();
  ok('Open in Studio goes to the Design page', await until(page, async () => (await page.locator('[data-testid="dsn-review"]:visible, .dsn-stage:visible').count()) > 0 && (await card.isVisible().catch(() => false)) === false, 15_000));
  await paintedIn(page, 'Studio, light', page.locator('body'));
  await shot(page, 'studio-1440-light');
  await page.locator('[data-testid="dsn-comment"]:visible').first().click();
  ok('the same comment is in Studio', await until(page, async () => (await page.getByText(NOTE, { exact: true }).filter({ visible: true }).count()) > 0, 15_000));
  await shot(page, 'studio-1440-comment');
  await page.locator('[data-testid="dsn-comment"]:visible').first().click();
  await applyTheme(page, 'dark');
  await shot(page, 'studio-1440-dark');
  await page.getByTestId('ns-tab-chat').first().click();
  await toMainStage(page);
  await page.setViewportSize({ width: 1680, height: 1089 });
  // A plain board: the last thing an agent wrote.
  await page.waitForTimeout(500);
  // Another agent's work: one session's writes close together count as one.
  must('draw late', spawnSync(process.execPath, [CLI, 'whiteboard', 'draw', 'yol-haritasi', '--spec', (() => { const f = join(SCRATCH, 'late.json'); writeFileSync(f, JSON.stringify({ elements: [{ type: 'card', text: 'Eylül: kurum paketi', color: 'purple', w: 280, h: 140 }] })); return f; })(), '--at', '2600,900'], { cwd: PROJ, env: { ...cleanEnv(HOME), CLAUDE_CODE_SESSION_ID: 'aaaaaaaa-0000-4000-8000-000000000001' }, encoding: 'utf-8' }));
  await say(page, 'TAHTA');
  ok('the plain board was opened', await reported(page, 'board'), last('board')?.out);
  // He is on the design: the board waits in its own tab until he goes to it.
  await page.getByText('Yol haritası', { exact: true }).last().click();
  ok('it opens at its place with the ring', await until(page, async () => (await page.locator('[data-testid="board-focus"]:visible').count()) === 1, 30_000));
  await page.waitForTimeout(1500);
  await shot(page, 'mac-board-dark');
  // Written in an answer: a row of its screens, and a path; both open the viewer.
  await say(page, 'SATIR');
  const row = page.locator('[data-testid="design-row"]:visible').last();
  ok('an inline board of a design is a row of its screens', await until(page, () => row.isVisible(), 20_000));
  ok('the row draws a cover of each screen', await until(page, () => row.evaluate((e) => { const i = [...e.querySelectorAll('img')]; return i.length === 2 && i.every((x) => x.complete && x.naturalWidth > 0); }), 45_000));
  await shot(page, 'mac-inline-row');
  const viewers = () => page.locator('[data-testid="design-card"]:visible').count();
  await row.click();
  ok('the row opens the viewer', await until(page, async () => (await viewers()) === 1, 15_000));
  await page.locator('.fullscreen-overlay-close:visible').first().click();
  await until(page, async () => (await viewers()) === 0, 5000);
  await page.getByText(`${FLOW}.excalidraw.md`).filter({ visible: true }).last().click();
  ok('a board path opens the viewer', await until(page, async () => (await viewers()) === 1, 15_000));
  await shot(page, 'mac-board-path');
  await page.keyboard.press('Escape');
  // The Whiteboard page is the canvas, as before.
  await page.getByTestId('ns-tab-whiteboards').first().click();
  ok('the Whiteboard page is still the canvas, with no ring', await until(page, async () => (await page.locator('.excalidraw:visible').count()) > 0, 20_000) && (await page.locator('[data-testid="board-focus"]:visible').count()) === 0 && (await viewers()) === 0);
  // Two named screens are exactly those two, and the card comes back from its tile the same.
  await page.getByTestId('ns-tab-chat').first().click();
  await toMainStage(page);
  await say(page, 'IKI');
  ok('two named screens were opened', await reported(page, 'two') && last('two')?.status === 0, last('two')?.out);
  const tile = page.locator('[data-testid="super-turn-card"]:visible').filter({ hasText: '2 screens' }).last();
  const two = async () => (await card.isVisible()) && (await card.locator('.dsn-step-pill span').first().innerText()).replace(/\s+/g, '') === '1/2';
  await until(page, () => tile.isVisible(), 20_000);
  await tile.click();
  ok('the viewer holds exactly the two, at 1 / 2', await until(page, two, 20_000), await card.locator('.dsn-step-pill').first().innerText().catch(() => 'no counter'));
  await paintedIn(page, 'two screens', card);
  await shot(page, 'mac-two-screens');
  const tab = page.locator('[data-testid="super-page-tab"]:visible').filter({ hasText: 'Öğrenciler design' });
  // A tile pressed while the card waits in its presentation tab opens a second tab of it, as for any card: close each.
  for (let i = await tab.count(); i > 0; i -= 1) {
    await tab.first().hover();
    await page.getByRole('button', { name: /: Öğrenciler design$/ }).filter({ visible: true }).first().click();
    await page.waitForTimeout(600);
  }
  ok('its tab closes', await until(page, async () => (await tab.count()) === 0, 10_000));
  await tile.click();
  ok('its chat tile brings the same two back', await until(page, two, 20_000));
  await shot(page, 'mac-two-screens-back');
  errors.push(...watch.errors, ...watch.failed);
  };

  // The card in its own window, with its screens, and one saved before this change (no screens on it).
  const windowLane = async () => {
    const path = `_dream_context/whiteboards/${FLOW}/${FLOW}.excalidraw.md`;
    const screens = [{ key: `${MASTER}:a-yeni`, mark: null, from: null }, { key: `${MASTER}:a-devam`, mark: null, from: null }];
    for (const [name, design] of [['its two screens', { screens }], ['a card without screens', undefined]]) {
      const w = await ctx.newPage();
      const ww = watchPage(w, `window ${name}`);
      await w.goto(`${base}/?present=${encodeURIComponent(JSON.stringify({ name: 'Tasarım', slides: [{ id: 'c1', title: 'Tasarım', label: 'Tasarım', path, ...(design ? { design } : {}) }], pair: false, at: 0 }))}&vault=proj`, { waitUntil: 'domcontentloaded' });
      ok(`own window, ${name}: the viewer, not the canvas`, await until(w, () => w.getByTestId('design-card').isVisible(), 25_000) && (await w.locator('.excalidraw:visible').count()) === 0);
      if (design) ok('own window: exactly the two screens', await until(w, async () => /2$/.test((await w.locator('.dsn-step-pill span').first().innerText()).replace(/\s+/g, '')), 10_000), await w.locator('.dsn-step-pill').first().innerText().catch(() => 'no counter'));
      await w.waitForTimeout(1200);
      await w.screenshot({ path: join(OUT, design ? 'own-window.png' : 'own-window-old-card.png') });
      errors.push(...ww.errors, ...ww.failed);
      await w.close();
    }
  };

  // Only the desktop layout changed: the viewer opens the screen at that size (criterion 7).
  const desktopLane = async () => {
    const got = await (await fetch(`${base}/api/design/changes/${FLOW2}?screens=genis`, { headers: { 'X-Dreamcontext-Vault': 'proj' } })).json();
    const screens = got.screens ?? [];
    ok('a change of the desktop layout alone marks its screen, at that size', screens.length === 1 && screens[0].key === 'genis' && screens[0].mark === 'changed' && screens[0].size === 'desktop', JSON.stringify(got).slice(0, 400));
    const w = await ctx.newPage();
    const ww = watchPage(w, 'desktop layout');
    await w.goto(`${base}/?present=${encodeURIComponent(JSON.stringify({ name: 'Genel bakış', slides: [{ id: 'c1', title: 'Genel bakış', label: 'Genel bakış', path: `_dream_context/whiteboards/${FLOW2}/${FLOW2}.excalidraw.md`, design: { screens } }], pair: false, at: 0 }))}&vault=proj`, { waitUntil: 'domcontentloaded' });
    const wide = async () => (await w.locator('.dsn-frame iframe:visible').evaluateAll((l) => l.map((e) => e.offsetWidth))).includes(1440);
    ok('the viewer opens it at the desktop size', await until(w, wide, 25_000), JSON.stringify(await w.locator('.dsn-frame iframe:visible').evaluateAll((l) => l.map((e) => e.offsetWidth))));
    await paintedIn(w, 'desktop layout', w.locator('body'));
    await w.screenshot({ path: join(OUT, 'own-window-desktop-layout.png') });
    errors.push(...ww.errors, ...ww.failed);
    await w.close();
  };

  // The phone, on the same stage.
  const post = async (path, body) => { const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': 'proj', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
  const macSetup = await post('/api/handsfree/mac/setup', {});
  const macLink = await post('/api/handsfree/mac/start', { vaults: ['proj'] });
  ok('the phone link is up', macSetup.status === 200 && macLink.status === 200, JSON.stringify([macSetup, macLink]).slice(0, 400));
  // A new pairing code ends the one before it: the phones pair one after another, then walk together.
  let paired = Promise.resolve();
  const phoneLane = async (theme) => {
    const pc = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: theme });
    await markAnnouncementsSeen(pc, base);
    const phone = await pc.newPage();
    const pw = watchPage(phone, `phone-${theme}`);
    paired = paired.then(async () => {
      const qr = (await post('/api/handsfree/mac/qr')).json.url;
      await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await until(phone, () => drawerShown(phone), 25_000);
    });
    await paired;
    await openSuper(phone);
    await phone.waitForTimeout(2500);
    // On the phone a card he can open is drawn as a preview under the answer.
    const tiles = phone.locator('[data-testid="super-turn-cards"]:visible .pg-present-preview-cell');
    const tile = tiles.first();
    const seen = await until(phone, () => tile.isVisible(), 20_000);
    ok(`phone ${theme}: the design's preview is under the answer`, seen);
    if (!seen) { await phone.screenshot({ path: join(OUT, `phone-debug-${theme}.png`) }); await pc.close(); return; }
    await tile.tap();
    const viewer = phone.getByTestId('phone-present');
    ok(`phone ${theme}: the viewer opens on the design`, await until(phone, () => viewer.getByTestId('design-card').isVisible(), 20_000));
    ok(`phone ${theme}: its bar names the screen and its place`, await until(phone, async () => /1.*3/.test(await phone.getByTestId('phone-present-screen').innerText()), 15_000), await phone.getByTestId('phone-present-screen').innerText().catch(() => 'no bar'));
    ok(`phone ${theme}: the changed places are outlined`, await until(phone, async () => (await viewer.getByTestId('dsn-changed-part').count()) >= 1, 20_000));
    await phone.waitForTimeout(1000);
    const name = await phone.getByTestId('phone-present-name').innerText();
    ok(`phone ${theme}: the bar says the screen's own name`, /Yeni başlıyor/.test(name), name);
    const d = await viewer.getByTestId('dsn-device').boundingBox();
    ok(`phone ${theme}: the screen stands in the middle`, Math.abs(d.x + d.width / 2 - 195) <= 2, JSON.stringify(d));
    await phone.screenshot({ path: join(OUT, `phone-390-${theme}.png`) });
    ok(`phone ${theme}: light and dark can be switched`, await viewer.getByTestId('dsn-theme-toggle').isVisible());
    await viewer.getByTestId('dsn-show-before').first().tap();
    await phone.waitForTimeout(700);
    await phone.screenshot({ path: join(OUT, `phone-390-${theme}-before.png`) });
    await viewer.getByTestId('dsn-dots').locator('button').nth(2).tap();
    await phone.waitForTimeout(1200);
    ok(`phone ${theme}: a dot goes to the third screen`, /3.*3/.test(await phone.getByTestId('phone-present-screen').innerText().catch(() => '')));
    await phone.screenshot({ path: join(OUT, `phone-390-${theme}-new.png`) });
    if (theme === 'dark') {
      // Before scrolls, After cannot: a drag down on a scrolled Before is the page's, never the viewer's close.
      await phone.getByTestId('present-close').tap();
      await until(phone, async () => (await viewer.count()) === 0, 10_000);
      await tiles.nth(1).tap();
      const before = viewer.getByTestId('dsn-show-before').first();
      await until(phone, async () => (await before.isVisible()) && (await before.isEnabled()), 20_000);
      await before.tap();
      await phone.waitForTimeout(1200);
      const cdp = await pc.newCDPSession(phone);
      const drag = async (dy) => {
        const y0 = dy > 0 ? 300 : 560;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: y0 }] });
        for (let k = 1; k <= 8; k += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: y0 + (dy * k) / 8 }] }); await phone.waitForTimeout(16); }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await phone.waitForTimeout(700);
      };
      const layer = viewer.getByTestId('dsn-earlier-overlay').first();
      const scrolled = async () => (await layer.count()) === 1 && (await layer.getAttribute('data-scrolled')) !== null;
      await drag(-260);
      ok('phone: a finger scrolls the longer Before', await scrolled());
      await drag(120);
      ok('phone: dragging back up leaves the viewer open', (await viewer.isVisible()) && await scrolled());
      await drag(260);
      ok('phone: back at the top, the viewer is still open', (await viewer.isVisible()) && !(await scrolled()));
      await drag(260);
      ok('phone: at the top a pull down closes it', await until(phone, async () => (await viewer.count()) === 0, 5000));
    }
    errors.push(...pw.errors, ...pw.failed);
    await pc.close();
  };
  // The phone in the iOS Simulator's Safari, over a real tunnel: Chromium at 390 px is not that phone.
  const iosLane = async () => {
    const udid = await simReady;
    const cf = await sim.until(async () => sim.serverTunnel(srv.pid), 15_000, 300);
    if (!cf || cf.guessed) throw new Error('the phone link has no tunnel of its own');
    iosProxy = await sim.startBridgeProxy({ upstream: cf.port, upstreamHost: new URL(macLink.json.url).host });
    iosTunnel = await sim.openOwnTunnel(cf.bin, iosProxy.port, join(SCRATCH, 'cf-home'));
    const t0 = Date.now();
    const V = '[data-testid="phone-present"] [data-testid="chat-panel-slide"] ';
    const ev = (code) => iosProxy.eval(`const all = (s) => [...document.querySelectorAll(s)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }); const txt = (s) => (all(s)[0]?.innerText ?? '').replace(/\\s+/g, ' ').trim(); ${code}`, 8000);
    const wait = (code, ms = 20_000) => sim.until(() => ev(code), ms, 300);
    const count = (s) => `return all(${JSON.stringify(s)}).length`;
    let off = 0;
    const tapOn = async (s, i = 0) => {
      const at = await ev(`const e = all(${JSON.stringify(s)})[${i}]; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
      if (!at) throw new Error(`iPhone: not on screen: ${s} [${i}]`);
      sim.tap(udid, at[0], at[1] + off);
    };
    const pic = async (name) => { await sim.sleep(1000); sim.screenshot(udid, join(OUT, `iphone-${name}.png`)); };
    const drawn = `const f = all('${V}.dsn-frame iframe'); return f.length > 0 && f.every((x) => { try { return x.contentDocument.body.innerText.trim().length > 0; } catch { return x.dataset.ready !== 'false'; } })`;
    const SCREEN = '[data-testid="phone-present-screen"]';
    const openTile = async (i) => {
      const cell = '[data-testid="super-turn-cards"] .pg-present-preview-cell';
      await wait(`return all('${cell}').length > ${i}`, 30_000);
      await ev(`all('${cell}')[${i}].scrollIntoView({ block: 'center' }); return 1`);
      await sim.sleep(900);
      await tapOn(cell, i);
      return wait(count(`${V}[data-testid="design-card"]`));
    };
    const closed = (ms = 6000) => wait(`return all('[data-testid="phone-present"]').length === 0`, ms);

    sim.simctl('ui', udid, 'appearance', 'dark');
    sim.quitSafari(udid);
    await sim.sleep(1000);
    const link = (await post('/api/handsfree/mac/qr')).json.url;
    sim.openUrl(udid, link.replace(/^https?:\/\/[^/]+/, iosTunnel.url));
    const home = await wait(count('[data-testid="pg-home"]'), 60_000);
    if (!home) sim.screenshot(udid, join(OUT, 'iphone-debug.png'));
    ok('iPhone: signs in over the tunnel', home);
    if (!home) return;
    // Where the page's top stands on the screen: one real tap, read back.
    await ev(`const d = document.createElement('div'); d.id = '__cal'; d.style.cssText = 'position:fixed;inset:0;z-index:2147483647'; d.addEventListener('touchstart', (e) => { window.__calY = e.touches[0].clientY; }, { passive: true }); document.body.appendChild(d); return 1`);
    sim.tap(udid, 200, 300);
    const y = await wait('return window.__calY ?? null', 5000);
    await ev(`document.getElementById('__cal')?.remove(); return 1`);
    if (y === null) throw new Error('iPhone: the calibration tap was not seen (a dialog over Safari?)');
    off = 300 - y;
    await tapOn('[data-testid="pg-list"] [data-testid="pg-row-super:proj"] .pg-chat-row');

    for (const theme of ['dark', 'light']) {
      sim.simctl('ui', udid, 'appearance', theme);
      await sim.sleep(800);
      ok(`iPhone ${theme}: the preview opens the viewer`, await openTile(0));
      ok(`iPhone ${theme}: the bar says the screen's own name and its place`, await wait(`return /Yeni başlıyor/.test(txt('[data-testid="phone-present-name"]')) && /1.*3/.test(txt('${SCREEN}'))`), await ev(`return txt('.pg-present-title')`));
      ok(`iPhone ${theme}: the changed places are outlined`, await wait(count(`${V}[data-testid="dsn-changed-part"]`)));
      await wait(drawn, 15_000);
      const mid = await ev(`const r = all('${V}[data-testid="dsn-device"]')[0].getBoundingClientRect(); const b = all('[data-testid="present-close"]')[0].getBoundingClientRect(); return { off: Math.abs(r.x + r.width / 2 - innerWidth / 2), wide: document.documentElement.scrollWidth - innerWidth, bar: b.top, top: r.top, bottom: b.bottom }`);
      ok(`iPhone ${theme}: the screen stands in the middle, under the bar, nothing wider than the phone`, mid.off <= 2 && mid.wide <= 0 && mid.bar >= 0 && mid.top >= mid.bottom, JSON.stringify(mid));
      await pic(`${theme}-after`);
      await tapOn(`${V}[data-testid="dsn-show-before"]`);
      ok(`iPhone ${theme}: Before is shown`, await wait(`return all('${V}[data-testid="dsn-show-before"]')[0].getAttribute('aria-selected') === 'true'`, 8000));
      await pic(`${theme}-before`);
      await tapOn(`${V}[data-testid="dsn-dots"] button`, 2);
      ok(`iPhone ${theme}: a dot goes to the third screen`, await wait(`return /3.*3/.test(txt('${SCREEN}'))`, 8000), await ev(`return txt('${SCREEN}')`));
      await wait(drawn, 15_000);
      await pic(`${theme}-third`);
      await tapOn('[data-testid="present-close"]');
      ok(`iPhone ${theme}: the cross closes it`, await closed());
    }

    // The screen that got shorter: its Before scrolls, and only a pull at its top closes the viewer.
    ok('iPhone: the shortened screen opens', await openTile(1));
    const before = `${V}[data-testid="dsn-show-before"]`;
    await wait(`return all('${before}')[0]?.disabled === false`);
    await tapOn(before);
    await sim.sleep(1200);
    const scrolled = () => ev(`return all('${V}[data-testid="dsn-earlier-overlay"][data-scrolled]').length > 0`);
    const isOpen = () => ev(`return all('[data-testid="phone-present"]').length > 0`);
    const drag = async (dy) => { const from = (dy > 0 ? 300 : 560) + off; sim.swipe(udid, 200, from, 200, from + dy, 0.3); await sim.sleep(900); };
    await drag(-260);
    ok('iPhone: a finger scrolls the longer Before', await scrolled());
    await pic('long-before-scrolled');
    await drag(100);
    ok('iPhone: a drag on the scrolled Before leaves the viewer open', await isOpen());
    for (let i = 0; i < 5 && await scrolled(); i += 1) await drag(260);
    ok('iPhone: back at the top, the viewer is still open', await isOpen() && !(await scrolled()));
    await drag(260);
    ok('iPhone: at the top a pull down closes it', await closed());
    const bad = iosProxy.hitsSince(t0).filter((h) => h.status >= 400);
    errors.push(...((await ev('return window.__simMarks.errors ?? []')).map((x) => `iPhone: ${x}`)), ...bad.map((h) => `iPhone: ${h.status} ${h.path}`));
  };
  // A plain board at a named place, one with no known write, and a board's file in a normal chat.
  const placesLane = async () => {
    const p = await ctx.newPage();
    const pw = watchPage(p, 'places');
    await p.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await applyTheme(p, 'dark');
    await p.waitForTimeout(2000);
    await toMainStage(p);
    const tabOf = (name) => p.locator('[data-testid="super-page-tab"]:visible').filter({ hasText: name }).first();
    const zoom = () => p.locator('.excalidraw:visible .reset-zoom-button').first().innerText().then((x) => parseInt(x, 10));
    await say(p, `YER ${placeId}`);
    ok('a board was opened at a named place', await reported(p, 'place') && last('place')?.status === 0, last('place')?.out);
    await tabOf('Yerler').click();
    const ring = p.locator('[data-testid="board-focus"]:visible');
    ok('the named place has the ring', await until(p, async () => (await ring.count()) === 1, 30_000));
    await p.waitForTimeout(1500);
    const [rb, cb] = [await ring.boundingBox(), await p.locator('.excalidraw:visible').first().boundingBox()];
    ok('it is framed in the middle, without the word Changed', !!rb && Math.abs(rb.x + rb.width / 2 - (cb.x + cb.width / 2)) < 60 && !/Changed/.test(await ring.innerText()), JSON.stringify({ rb, cb }));
    await shot(p, 'mac-board-named-place');
    await say(p, 'BUTUN');
    ok('a board with no known write was opened', await reported(p, 'whole') && last('whole')?.status === 0, last('whole')?.out);
    await tabOf('Eski tahta').click();
    // 3080 px of drawing in a panel under 800 px: whole only when it is zoomed out.
    ok('it is fitted whole, with no ring', await until(p, async () => (await zoom()) <= 30, 30_000) && (await ring.count()) === 0, `${await zoom().catch(() => '?')} %`);
    await shot(p, 'mac-board-whole');
    await p.locator('[data-testid="drawer-project-add"]:visible').first().click();
    const plain = p.locator('[data-testid="new-chat-claude"]:visible').first();
    if (await until(p, () => plain.isVisible(), 3000)) await plain.click();
    await p.waitForTimeout(2500);
    await say(p, 'DOSYA');
    ok('present <board file> in a normal chat', await reported(p, 'file') && last('file')?.status === 0, last('file')?.out);
    ok("the chat's panel holds the viewer, not the canvas", await until(p, async () => (await p.locator('[data-testid="design-card"]:visible').count()) === 1, 30_000) && (await p.locator('.excalidraw:visible').count()) === 0);
    await paintedIn(p, "a normal chat's panel", p.locator('[data-testid="design-card"]:visible').first());
    await shot(p, 'mac-normal-chat-present');
    errors.push(...pw.errors, ...pw.failed);
    await p.close();
  };
  const lanes = await Promise.allSettled(Object.entries({ mac: macLane, window: windowLane, desktop: desktopLane, dark: () => phoneLane('dark'), light: () => phoneLane('light'), ...(IOS ? { ios: iosLane } : {}) })
    .filter(([k]) => !args.only || args.only.split(',').includes(k)).map(([, run]) => run()));
  // Alone: it changes what stands on the shared stage.
  if (!args.only || args.only.split(',').includes('places')) lanes.push(...await Promise.allSettled([placesLane()]));
  for (const l of lanes) if (l.status === 'rejected') result.fails.push(`crash: ${l.reason?.stack ?? l.reason}`);
  if (lanes.some((l) => l.status === 'rejected')) await Promise.all(ctx.pages().map((q, i) => q.screenshot({ path: join(OUT, `debug-${i}.png`) }))).catch(() => {});
  ok('no console error and no failed request', errors.length === 0, errors.join('\n      '));
} catch (err) {
  result.fails.push(`crash: ${err?.stack ?? err}`);
} finally {
  await browser?.close().catch(() => {});
  iosTunnel?.child.kill();
  iosProxy?.close();
  srv?.kill();
  if (booted) sim.simctl('shutdown', booted);
  if (result.fails.length) { try { cpSync(join(SCRATCH, 'server.log'), join(OUT, 'server.log')); } catch { /* no server */ } }
  console.log(summary());
  // The server may still be writing its last file: try again, and never hide the result above.
  try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log(`  left behind: ${SCRATCH} (${e.code})`); }
}
process.exit(result.fails.length ? 1 : 0);
