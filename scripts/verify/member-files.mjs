#!/usr/bin/env node
/**
 * A member's "Files and media" (task ai-team-uyesinin-sag-panelinde-medya…, plan uye-medya-gecmisi
 * r3, criterion 13).
 *
 *   npm run build && node scripts/verify/member-files.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), real Chromium, a stand-in `claude` (no tokens).
 * Fictional fixture: project acme-storefront; member "Ledger · Key Metrics" whose transcript
 * (registered in the agent-session index, as recordAgentSession writes it) wrote a PNG, an HTML
 * page that shows a sibling picture, a PDF, a markdown file and a short MP4, drew a board and put a
 * markdown link in its reply; member "Quill" made nothing. Asserts and shoots:
 *   (a) Overview: "Files and media" with four tiles and "N ›"; the empty member's one line;
 *   (b) "N ›": the full view, "‹ Overview", chips with counts, date groups, grid / list per chip;
 *   (c) each kind pressed once and its viewer captured (the page rendered with its picture, the
 *       clip and the markdown in the side panel, the PDF, the board, the picture);
 *   (d) 360 px and 390 px panel in a 1440 window, light and dark, filled and empty;
 *   (e) no console errors.
 * Screenshots: <outDir>/<nn>-<what>.png.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, reporter, stage, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-member-files-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CTX = join(PROJ, '_dream_context');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'member-files'));
const SLUG = 'ledger';
const EMPTY = 'quill';
const SID = '5e1f0000-0000-4000-8000-00000000f001';
const BOARD = 'checkout-funnel';
const DAY = 86_400_000;

const env = (extra = {}) => ({ ...cleanEnv(HOME), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:/opt/homebrew/bin:${dirname(process.execPath)}`, ...extra });
const dc = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(), encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();

/** A one-page PDF with a line of text (hand-built, offsets computed). */
function tinyPdf(text) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 20 Tf 40 200 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(CTX, 'state'), join(PROJ, 'out', 'report'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI }));
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' })],
    ['ledger', dc(['agents', 'create', SLUG, '--title', 'Ledger · Key Metrics', '--prompt', 'Reads the daily numbers and reports them.'])],
    ['quill', dc(['agents', 'create', EMPTY, '--title', 'Quill · Checkout QA', '--prompt', 'Tests the checkout flows.'])],
    ['board', dc(['whiteboard', 'create', 'Checkout funnel'])],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);

  // The files the member made (fictional numbers).
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x6d4aff:s=640x400', '-vf', "drawbox=x=60:y=260:w=80:h=100:color=white@0.9:t=fill,drawbox=x=180:y=200:w=80:h=160:color=white@0.9:t=fill,drawbox=x=300:y=140:w=80:h=220:color=white@0.9:t=fill,drawbox=x=420:y=90:w=80:h=270:color=white@0.9:t=fill", '-frames:v', '1', join(PROJ, 'out', 'weekly-signups.png')]);
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x1f9d6b:s=480x300', '-vf', 'drawbox=x=40:y=40:w=400:h=220:color=white@0.85:t=8', '-frames:v', '1', join(PROJ, 'out', 'report', 'chart.png')]);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=duration=2:size=480x270:rate=25', '-pix_fmt', 'yuv420p', join(PROJ, 'out', 'funnel-walkthrough.mp4')]);
  writeFileSync(join(PROJ, 'out', 'report', 'index.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><title>Weekly numbers</title>',
    '<style>body{font:16px system-ui;margin:32px;color:#1d1b29}h1{font-size:24px}img{max-width:100%;border-radius:8px}</style></head>',
    '<body><h1>Weekly numbers</h1><p>Signups up 12% week over week (fictional).</p><img src="chart.png" alt="chart"></body></html>',
  ].join('\n'));
  writeFileSync(join(PROJ, 'out', 'q1-prices.pdf'), tinyPdf('Q1 prices (fictional)'));
  writeFileSync(join(PROJ, 'out', 'daily-note.md'), '# Daily note\n\n- Signups: 412 (fictional)\n- Trial starts: 96\n\n| Day | Signups |\n|---|---|\n| Mon | 61 |\n| Tue | 58 |\n');

  // The member's transcript, registered in the session index the way recordAgentSession writes it.
  const real = realpathSync(PROJ);
  const key = createHash('sha256').update(real, 'utf8').digest('hex').slice(0, 16);
  const local = join(HOME, '.dreamcontext', 'local', key);
  mkdirSync(local, { recursive: true });
  const now = Date.now();
  writeFileSync(join(local, 'agent-sessions.json'), JSON.stringify({ agents: { [SLUG]: [{ id: SID, at: new Date(now - 20 * DAY).toISOString(), kind: 'chat', hadTurns: true }] } }, null, 2));
  const tdir = join(HOME, '.claude', 'projects', real.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(tdir, { recursive: true });
  const at = (ms) => new Date(now - ms).toISOString();
  const asst = (content, ms) => JSON.stringify({ type: 'assistant', timestamp: at(ms), sessionId: SID, cwd: real, uuid: `u-${ms}`, message: { role: 'assistant', content } });
  const user = (text, ms) => JSON.stringify({ type: 'user', timestamp: at(ms), sessionId: SID, cwd: real, uuid: `q-${ms}`, message: { role: 'user', content: text } });
  const tool = (name, input, id) => ({ type: 'tool_use', id, name, input });
  const p = (rel) => join(real, rel);
  writeFileSync(join(tdir, `${SID}.jsonl`), [
    user('Make me the weekly numbers.', 20 * DAY + 60_000),
    asst([tool('Write', { file_path: p('out/daily-note.md'), content: '…' }, 't1')], 20 * DAY),
    asst([tool('Write', { file_path: p('out/q1-prices.pdf'), content: '…' }, 't2')], 3 * DAY),
    asst([tool('Bash', { command: `dreamcontext whiteboard draw ${BOARD} --spec /tmp/funnel.json` }, 't3')], 2 * DAY),
    asst([tool('Write', { file_path: p('out/funnel-walkthrough.mp4'), content: '…' }, 't4')], 2 * DAY - 60_000),
    asst([tool('Write', { file_path: p('out/report/index.html'), content: '…' }, 't5')], 3 * 3600_000),
    asst([tool('Bash', { command: 'dreamcontext present out/report/index.html' }, 't6')], 3 * 3600_000 - 60_000),
    asst([{ type: 'text', text: 'The source is [NeonBI weekly](https://neonbi.example/d/weekly).' }], 2 * 3600_000),
    asst([tool('Write', { file_path: p('out/weekly-signups.png'), content: '…' }, 't7')], 3600_000),
    asst([{ type: 'text', text: 'Here is the chart: ![signups](out/weekly-signups.png)' }], 3600_000 - 60_000),
  ].join('\n') + '\n');
}

const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

async function openPanel(page, slug, width, theme) {
  await page.evaluate((w) => { localStorage.setItem('dc.super.panelW.today', String(w)); }, width);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await applyTheme(page, theme);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(120); }
  await openMember(page, slug);
  const st = stage(page, `m:${slug}`);
  const panel = st.locator('[data-testid="super-page-panel"]');
  await until(page, async () => (await panel.locator('[data-testid="member-panel-head"]').count()) === 1, 30000);
  const ov = panel.getByTestId('member-tab-overview');
  if (await ov.count()) await ov.click();
  return panel;
}

async function run(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  const api = await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/media`);
  const kinds = (api.json?.items ?? []).map((i) => i.kind).sort();
  ok('route: 200 with the seven things the member made', api.status === 200 && kinds.join(',') === 'board,html,image,link,pdf,text,video', JSON.stringify(api).slice(0, 900));
  ok('route: the page\'s sibling picture is not listed on its own (never written by the member)', !(api.json?.items ?? []).some((i) => i.path === 'out/report/chart.png'));

  let n = 0;
  const nn = () => String(++n).padStart(2, '0');
  for (const width of [360, 390]) {
    for (const theme of ['light', 'dark']) {
      const panel = await openPanel(page, SLUG, width, theme);
      const row = panel.locator('[data-section="files"], [data-testid="member-files-strip"]').first();
      const strip = panel.getByTestId('member-files-strip');
      const has = await until(page, async () => (await strip.count()) === 1, 15000);
      ok(`(a) ${width}/${theme}: Overview row with tiles`, has);
      const tiles = await strip.getByTestId('member-files-tile').count();
      ok(`(a) ${width}/${theme}: four tiles`, tiles === 4, String(tiles));
      const all = (await panel.getByTestId('member-files-all').innerText().catch(() => '')).trim();
      ok(`(a) ${width}/${theme}: "7 ›"`, all === '7 ›', all);
      const pw = await panel.evaluate((el) => Math.round(el.getBoundingClientRect().width));
      ok(`(d) panel is ${width}px`, Math.abs(pw - width) <= 2, String(pw));
      await strip.scrollIntoViewIfNeeded().catch(() => {});
      await calm(page);
      await shot(page, `${nn()}-overview-${width}-${theme}`);
      void row;

      await panel.getByTestId('member-files-all').click();
      const view = panel.getByTestId('member-files-view');
      ok(`(b) ${width}/${theme}: the full view opens`, await until(page, async () => (await view.count()) === 1, 8000));
      ok(`(b) ${width}/${theme}: "‹ Overview" head, tab bar hidden`, (await panel.getByTestId('member-files-back').count()) === 1 && (await panel.getByTestId('member-tabs').count()) === 0);
      const chips = (await panel.locator('[data-testid^="member-files-chip-"]').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
      ok(`(b) ${width}/${theme}: chips with counts`, chips.join('|') === 'All 7|Media 2|Docs 2|Boards 1|Pages 1|Links 1', chips.join('|'));
      const groups = await panel.locator('[data-testid="member-files-group"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-group')));
      ok(`(b) ${width}/${theme}: date groups`, groups[0] === 'today' && groups.includes('week') && groups.length >= 3, groups.join(','));
      const cols = await panel.locator('.mf-grid').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      ok(`(b) ${width}/${theme}: three columns`, cols === 3, String(cols));
      await calm(page);
      await shot(page, `${nn()}-all-${width}-${theme}`);
      await panel.getByTestId('member-files-chip-docs').click();
      await calm(page, 500);
      ok(`(b) ${width}/${theme}: Docs is a list`, (await panel.getByTestId('member-files-row').count()) === 2 && (await panel.getByTestId('member-files-tile').count()) === 0);
      await shot(page, `${nn()}-docs-${width}-${theme}`);
      await panel.getByTestId('member-files-chip-links').click();
      await calm(page, 500);
      await shot(page, `${nn()}-links-${width}-${theme}`);
      await panel.getByTestId('member-files-back').click();
      ok(`(b) ${width}/${theme}: "‹ Overview" returns`, await until(page, async () => (await panel.getByTestId('member-files-strip').count()) === 1, 5000));

      const empty = await openPanel(page, EMPTY, width, theme);
      ok(`(a) ${width}/${theme}: the empty member's one line`, await until(page, async () => (await empty.getByTestId('member-files-empty').count()) === 1, 15000));
      await empty.getByTestId('member-files-empty').scrollIntoViewIfNeeded().catch(() => {});
      await calm(page);
      await shot(page, `${nn()}-empty-${width}-${theme}`);
    }
  }

  // (c) every kind pressed once, light, 360 px.
  const panel = await openPanel(page, SLUG, 360, 'light');
  await until(page, async () => (await panel.getByTestId('member-files-all').count()) === 1, 15000);
  await panel.getByTestId('member-files-all').click();
  await until(page, async () => (await panel.getByTestId('member-files-view').count()) === 1, 8000);
  const press = async (kind, check, name) => {
    await panel.getByTestId('member-files-chip-all').click();
    const tile = panel.locator(`[data-testid="member-files-tile"][data-kind="${kind}"] .mf-tile-box`).first();
    await tile.click();
    const seen = await until(page, check, 15000);
    await page.waitForTimeout(1800);
    await shot(page, `${nn()}-open-${name}`);
    ok(`(c) ${name} opens in its viewer`, seen);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    if (await page.locator('[data-testid="member-files-slideover"]').count()) {
      await page.locator('[data-testid="member-files-slideover"] button[aria-label]').first().click().catch(() => {});
      await page.waitForTimeout(400);
    }
  };
  await press('image', async () => (await page.locator('img[src*="weekly-signups.png"]:not(.mf-thumb)').count()) > 0, 'picture');
  await press('html', async () => {
    const f = page.frameLocator('iframe').first();
    return (await f.locator('h1:has-text("Weekly numbers")').count()) > 0 && (await f.locator('img').evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false));
  }, 'page');
  await press('pdf', async () => (await page.locator('canvas, embed, iframe, [class*="pdf"]').count()) > 0, 'pdf');
  await press('board', async () => (await page.locator('.excalidraw, [class*="board-full"], [data-testid*="board"]').count()) > 0, 'board');
  await press('video', async () => (await page.locator('[data-testid="member-files-slideover"] video').count()) > 0, 'clip');
  await panel.getByTestId('member-files-chip-docs').click();
  await panel.locator('[data-testid="member-files-row"][data-kind="text"] .mf-row-name').click();
  ok('(c) markdown opens in the side panel, rendered', await until(page, async () => (await page.locator('[data-testid="member-files-slideover"] table').count()) > 0, 15000));
  await page.waitForTimeout(1200);
  await shot(page, `${nn()}-open-markdown`);

  ok('(e) no console errors or failed requests', watch.errors.length === 0 && watch.failed.length === 0, [...watch.errors, ...watch.failed].join('\n'));
  await context.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await run(browser, `http://127.0.0.1:${port}`); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
