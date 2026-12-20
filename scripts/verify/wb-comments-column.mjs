#!/usr/bin/env node
/**
 * Board comments, direction A (owner 5 Dec, plan tahta-yorum-paneli): the owner's Comments panel is
 * a fixed 344 px column that pushes the board; one quiet status slot ("Super is answering · 1 of 8
 * replied"); an agent's reply threaded under its comment with Resolve and Reply; the pins' switch
 * is an eye in the head; the writing box, the Super pill and the zoom group never overlap the
 * column (measured with getBoundingClientRect at 1440 and at a narrow window, both themes).
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-comments-column.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), a stand-in `claude` Super that answers the
 * comments through `dreamcontext whiteboard comments reply`. Shots at 1440x900, DPR 1. Fictional
 * names throughout.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, pageFetch, readNd, reporter, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-wb-comments-column-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const args = process.argv.slice(2);
const OUT = resolve(args.find((a) => !a.startsWith('--')) || join(REPO, 'tmp', 'verify', 'wb-comments-column'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SLUG = 'finans-tasarimi';
const CARDS = ['Finans', 'Koçluk', 'Kurum finansı', 'Hakediş', 'Aboneler', 'Borç dökümü', 'Hakediş dökümü', 'Profil', 'Bildirimler', 'Takvim'];
const SPEC = JSON.stringify({ elements: [
  { type: 'row', gap: 40, items: CARDS.slice(0, 5).map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple', 'orange', 'blue'][i], w: 220, h: 300 })) },
] });
const SPEC2 = JSON.stringify({ elements: [
  { type: 'row', gap: 40, items: CARDS.slice(5).map((text, i) => ({ type: 'card', text, color: ['green', 'purple', 'orange', 'blue', 'green'][i], w: 220, h: 300 })) },
] });
const TEXTS = [
  'Hakediş kartında dönem seçici görünmüyor',
  'buraya bir bilgi ikonu koysak da anlamayanlar tıklayıp anlasa',
  'burası kaydırılabilir uzun bir ekran değil mi aslında? anlamadım bunu tek uzun bir sayfa yapalım',
  'bunu genişletebilmesi gerekmez mi',
  'Bu şu anlık bu tip bir ayrıma sahip değiliz',
  'şu anlık bunu söyleyemiyoruz ama yeni tasarımda hocalar da kurumlar da gider kaydedebilecek',
  'koçluğa ayrı sayfa açmama konusunu tekrarlıyorum',
  'kurum fnansında öğrencilerden beklenenler ödeme kaydetme butonu var mı',
  'bu kart da çok kalabalık, sadeleştir',
];

// The Super: on a [Board comments ...] turn it answers the first id at once, then holds (the
// "1 of N replied" state is shot meanwhile), then answers the rest.
const ANSWER = `
  if (text.startsWith('[super')) return 'noted';
  const m = text.match(/\\[Board comments board=([a-z0-9-]+) ids=([a-z0-9,]+)/);
  if (!m) return 'Tamam.';
  const ids = m[2].split(',');
  await sleep(2500);
  for (const [i, id] of ids.entries()) {
    const r = cli('whiteboard', 'comments', 'reply', m[1], id, '--as', 'Super', 'Koçluk ayrı sayfa olmadı: Finans’ta Dersler | Koçluk sekmesi olarak kaldı, kartı iki satıra indirdim.');
    report({ kind: 'replied', id, status: r.status, out: r.out.slice(0, 300) });
    await sleep(i === 0 ? 40000 : 400);
  }
  return 'Hepsini cevapladım.';`;
const STANDIN = superStandin({ reports: REPORTS, cli: CLI, main: ANSWER, member: "return 'ok';" });

const dc = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: PROJ, env: env(), encoding: 'utf-8' });
const replied = () => readNd(REPORTS).filter((r) => r.kind === 'replied');

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'spec.json'), SPEC);
  writeFileSync(join(PROJ, 'spec2.json'), SPEC2);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  spawnSync('git', ['-C', PROJ, 'config', 'user.name', 'Deniz Kaya'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['board', dc('whiteboard', 'create', 'Finans tasarımı', '--json')],
    ['draw 1', dc('whiteboard', 'draw', SLUG, '--spec', join(PROJ, 'spec.json'), '--at', '0,0')],
    ['draw 2', dc('whiteboard', 'draw', SLUG, '--spec', join(PROJ, 'spec2.json'), '--at', '0,380')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

const FIELD = '[data-testid="board-composer"]';
const PANEL = '[data-testid="wb-comments-panel"]';
const ASK = '[data-testid="wb-comments-ask"]';
const askState = (page) => page.locator(ASK).first().getAttribute('data-state').catch(() => null);
const askText = (page) => page.locator(ASK).first().innerText().catch(() => '');

async function toBoard(page) {
  await page.evaluate((slug) => { window.location.hash = `#wb=${slug}`; }, SLUG);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  await page.getByTestId('ns-tab-whiteboards').first().click({ timeout: 10000 }).catch(() => {});
  const titled = async () => (await page.locator('.wbp-shell-main').innerText().catch(() => '')).includes('Finans tasarımı');
  const loaded = async () => (await page.locator(FIELD).count()) > 0 && (await page.locator('.wbp-shell-main .excalidraw').count()) > 0 && await titled();
  if (!(await until(page, loaded, 6000))) await page.locator('.wbx .wbx-row-open', { hasText: 'Finans' }).first().click().catch(() => {});
  return until(page, loaded, 20000);
}

const panelOpen = async (page) => (await page.locator(PANEL).count()) > 0;
async function openPanel(page) {
  if (await panelOpen(page)) return true;
  await page.getByTestId('wb-comment-tool').first().click({ timeout: 5000 }).catch(() => {});
  const on = await until(page, () => panelOpen(page), 5000);
  // One press: the tool and its panel are on together (the owner's real state after a press).
  return on;
}

/** Every pair of the four boxes, clear of each other (and the column's box). */
async function overlaps(page) {
  return page.evaluate(({ PANEL, FIELD }) => {
    const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return r.width && r.height ? { l: r.left, t: r.top, r: r.right, b: r.bottom } : null; };
    const boxes = {
      column: box(PANEL),
      field: box(`${FIELD}`),
      pill: box('[data-testid="super-dock"] .super-others-stack') ?? box('[data-testid="super-dock"]'),
      zoom: box('.wb-canvas-wrap .layer-ui__wrapper__footer-left'),
      toolbar: box('.wb-canvas-wrap .App-toolbar') ?? box('.wb-canvas-wrap .App-menu_top .Stack'),
    };
    const names = Object.keys(boxes).filter((k) => boxes[k]);
    const hits = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const a = boxes[names[i]]; const b = boxes[names[j]];
      const x = Math.min(a.r, b.r) - Math.max(a.l, b.l); const y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
      if (x > 0 && y > 0) hits.push(`${names[i]}×${names[j]} ${Math.round(x)}x${Math.round(y)}`);
    }
    const round = (o) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
    return { hits, boxes: Object.fromEntries(names.map((n) => [n, round(boxes[n])])) };
  }, { PANEL, FIELD });
}

const canvasWidth = (page) => page.locator('.wbp-canvas').first().evaluate((el) => Math.round(el.getBoundingClientRect().width)).catch(() => 0);

async function shotBoth(page, n, label, prepare) {
  const out = [];
  for (const theme of ['dark', 'light']) {
    await applyTheme(page, theme);
    await page.waitForTimeout(500);
    await openPanel(page);
    if (prepare) await prepare();
    await page.waitForTimeout(400);
    const m = await overlaps(page);
    ok(`${label} (${theme}, 1440): nothing overlaps`, m.hits.length === 0, `${m.hits.join(', ')} ${JSON.stringify(m.boxes)}`);
    const name = `result-${n + (theme === 'light' ? 1 : 0)}.png`;
    await page.screenshot({ path: join(OUT, name) });
    console.log(`  shot ${name} (${label}, ${theme}) ${JSON.stringify(m.boxes)}`);
    out.push(name);
  }
  return out;
}

async function main() {
  let srv = null;
  let browser = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(desktopShell(KEY));
    const page = await context.newPage();
    const watch = watchPage(page, 'main');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    ok('the stand-in Super is running', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn' && r.role === 'super'), 60000));
    ok('the Whiteboard page opened the board', await toBoard(page));

    // Eight open comments on the cards and one resolved with a reply.
    const ids = [];
    for (const [i, text] of TEXTS.entries()) {
      const r = await pageFetch(page, VAULT, 'POST', `/whiteboards/${SLUG}/comments`, { text, x: 40 + (i % 5) * 260, y: 60 + Math.floor(i / 5) * 380 });
      ok(`setup: comment ${i + 1}`, r.status === 201, JSON.stringify(r).slice(0, 200));
      ids.push(r.json?.comment?.id);
    }
    const last = ids[ids.length - 1];
    dc('whiteboard', 'comments', 'reply', SLUG, last, '--as', 'Super', 'Kartı iki satıra indirdim.');
    dc('whiteboard', 'comments', 'resolve', SLUG, last);
    ok('the pins arrive', await until(page, async () => (await page.locator('[data-testid="wb-comment-pin"]').count()) >= 8, 15000));

    const wide = await canvasWidth(page);
    ok('the panel opens as the column', await openPanel(page));
    ok('the column sits in the board card slot', await until(page, async () => (await page.locator('[data-testid="wbp-comments-col"] [data-testid="wb-comments-panel"]').count()) === 1, 5000));
    const narrowed = await canvasWidth(page);
    ok('the column pushes the board (344 px narrower)', Math.abs(wide - narrowed - 345) <= 2, `${wide} -> ${narrowed}`);
    ok('"Library" drops to its icon while the column is open', await page.evaluate(() => [...document.querySelectorAll('.wb-canvas-wrap .sidebar-trigger__label')].every((el) => getComputedStyle(el).display === 'none')));
    ok('there is no "Show comments" switch row; the eye is in the head', (await page.locator('.wbc-switch').count()) === 0 && (await page.getByTestId('wb-comments-show').count()) === 1);
    ok('ready: "Send 8 to Super"', await until(page, async () => (await askState(page)) === 'ready' && /Send 8 to Super/.test(await askText(page)), 15000), await askText(page));
    ok('the only filled surface in the panel is the Send button', await page.locator(PANEL).first().evaluate((root) => {
      const accent = getComputedStyle(root.querySelector('[data-testid="wb-comments-send"]')).backgroundColor;
      // The numbered pin badges (18 px, as on the board) are labels, not surfaces.
      return [...root.querySelectorAll('*')].filter((el) => getComputedStyle(el).backgroundColor === accent && !el.closest('[data-testid="wb-comments-ask"]') && !el.classList.contains('wbc-row-pin')).length === 0;
    }).catch(() => false));
    const shots = [];
    shots.push(['Göndermeden önce', ...(await shotBoth(page, 1, 'before sending'))]);

    // The eye hides and shows the pins.
    await page.getByTestId('wb-comments-show').click();
    ok('the eye hides the pins', await until(page, async () => (await page.locator('[data-testid="wb-comment-pin"]').count()) === 0, 3000));
    await page.getByTestId('wb-comments-show').click();
    ok('and shows them again', await until(page, async () => (await page.locator('[data-testid="wb-comment-pin"]').count()) >= 8, 3000));

    // Send: the Super answers one, then holds.
    await page.getByTestId('wb-comments-send').click();
    ok('one quiet line: "Super is answering · 1 of 8 replied"', await until(page, async () => (await askState(page)) === 'working' && /Super is answering · 1 of 8 replied/.test(await askText(page)), 30000), await askText(page));
    ok('the reply is threaded under its comment', await until(page, async () => (await page.locator(`${PANEL} [data-testid="wb-comment-reply-preview"]`).count()) === 1, 5000));
    ok('with Resolve and Reply', (await page.getByTestId('wb-comment-row-resolve').count()) === 1 && (await page.getByTestId('wb-comment-row-reply').count()) === 1);
    shots.push(['Super cevaplıyor', ...(await shotBoth(page, 3, 'Super answering'))]);

    // The Super window takes the right edge: the column steps away and comes back.
    await page.getByTestId('wb-comments-open-chat').click();
    const dockOpen = async () => (await page.locator('[data-testid="super-dock"]').first().getAttribute('data-open').catch(() => null)) === 'true';
    ok('Open chat opens the Super window', await until(page, dockOpen, 5000));
    ok('the column steps away while it is open', await until(page, async () => !(await panelOpen(page)), 3000));
    await page.getByTestId('super-dock-minimize').first().click({ timeout: 5000 }).catch(() => {});
    ok('and comes back when it closes', await until(page, () => panelOpen(page), 5000));

    ok('every reply wrote', await until(page, async () => replied().length === 8, 90000), JSON.stringify(replied()).slice(0, 300));
    ok('"All 8 answered" with "New reply? It waits again"', await until(page, async () => (await askState(page)) === 'all-answered' && /All 8 answered/.test(await askText(page)) && /New reply\? It waits again/.test(await askText(page)), 15000), await askText(page));
    shots.push(['Hepsi cevaplandı', ...(await shotBoth(page, 5, 'all answered'))]);

    // Resolve from the row moves it to Resolved; Reopen brings it back.
    const openBefore = await page.locator(`${PANEL} [data-testid="wb-comment-row"]`).count();
    await page.getByTestId('wb-comment-row-resolve').first().click();
    ok('Resolve takes the comment off the open list', await until(page, async () => (await page.locator(`${PANEL} [data-testid="wb-comment-row"]`).count()) === openBefore - 1, 5000));
    await page.getByTestId('wb-comments-tab-resolved').click();
    ok('Resolved lists two', await until(page, async () => (await page.locator(`${PANEL} [data-testid="wb-comment-row"]`).count()) === 2, 5000));
    await page.getByTestId('wb-comment-row-reopen').first().click();
    ok('Reopen brings it back', await until(page, async () => (await page.locator(`${PANEL} [data-testid="wb-comment-row"]`).count()) === 1, 5000));
    shots.push(['Çözülenler sekmesi', ...(await shotBoth(page, 7, 'resolved tab', async () => { await page.getByTestId('wb-comments-tab-resolved').click().catch(() => {}); }))]);

    // A narrower window.
    for (const [w, h] of [[1180, 800], [1024, 768]]) {
      await page.setViewportSize({ width: w, height: h });
      await applyTheme(page, 'dark');
      await page.waitForTimeout(800);
      await openPanel(page);
      await page.getByTestId('wb-comments-tab-open').click().catch(() => {});
      await page.waitForTimeout(400);
      const m = await overlaps(page);
      ok(`at ${w} px nothing overlaps`, m.hits.length === 0, `${m.hits.join(', ')} ${JSON.stringify(m.boxes)}`);
      await page.screenshot({ path: join(OUT, `narrow-${w}.png`) });
      console.log(`  shot narrow-${w}.png ${JSON.stringify(m.boxes)}`);
    }

    // Closing gives the board its width back.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
    await page.getByTestId('wb-comments-close').click();
    ok('closed, the board is as wide as before', await until(page, async () => Math.abs((await canvasWidth(page)) - wide) <= 2, 3000), `${await canvasWidth(page)} vs ${wide}`);
    ok('the pill is back at its corner', await page.evaluate(() => !document.documentElement.style.getPropertyValue('--dc-right-column')));

    // The phone keeps its sheet.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(800);
    ok('390 px: no column; the phone keeps its own layout', await until(page, async () => (await page.locator('[data-testid="wbp-comments-col"]').count()) === 0 && (await page.locator('.wbc-dock--owner, .wbc-panel--owner').count()) === 0, 5000));
    await page.screenshot({ path: join(OUT, 'phone-390.png') });

    const problems = [...watch.errors, ...watch.failed];
    ok('no console errors or failed requests', problems.length === 0, problems.join('\n'));
    console.log(`SHOTS ${JSON.stringify(shots)}`);
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
  }
  const line = summary();
  console.log(line);
  if (!/ 0 failed/.test(line)) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
