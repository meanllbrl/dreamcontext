#!/usr/bin/env node
/**
 * Owner 2026-12-06 (Tilki): the Super said "rapor ekranında açık" while his panel still showed the
 * tab he had opened himself, and no chip came under that answer ("bari o mesajın altında chip
 * olarak göstersin"). Replayed exactly:
 *   1 the owner puts a picture side by side himself (his own arrangement);
 *   2 the Super opens a report the way the field Super did, its answer piped through
 *     `| grep -E '"state"|note|error|queued|container'`, and words its reply from the answer;
 *   3 seen: his picture stays, the report waits as its own tab with a dot, the reply says where it
 *     is (never "açık"), and the report's chip is under that reply;
 *   4 a click on the chip opens the report.
 *   5 that report is now HIS side by side page; the Super opens another page: his report stays,
 *     the new page waits as its own tab with a dot, and the reply says so (never "açık").
 * Shots at the reference's width (1800 css px at 2x = 3600 px).
 *
 *   npm run build && node scripts/verify/super-rapor-yan-sekme.mjs <outDir>
 *
 * The real dashboard server from dist (scratch HOME) and a stand-in `claude` that plays main Super
 * and runs the REAL `dreamcontext super open`, recorded as a Bash tool call. No tokens.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, pageFetch, reporter, sayOnStage, stage, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-rapor-yan-sekme-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'tilki-demo';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'super-rapor-yan-sekme'));
const W = 1800; const H = 1169;

const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

const GREP = '"state"|note|error|queued|container';
const MAIN = `
  globalThis.ids = globalThis.ids || {};
  const ids = globalThis.ids;
  const call = async (args, pipe) => {
    const id = 'toolu_' + Math.random().toString(36).slice(2);
    const input = { command: 'dreamcontext ' + args.map((a) => (/\\s/.test(a) ? JSON.stringify(a) : a)).join(' ') + (pipe ? " 2>&1 | grep -E '" + pipe + "'" : ''), description: 'Stage' };
    const use = { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] };
    out({ type: 'assistant', message: use }); row({ type: 'assistant', message: use });
    const r = cli(...args);
    const re = pipe ? new RegExp(pipe) : null;
    const shown = re ? r.out.split('\\n').filter((l) => re.test(l)).join('\\n') : r.out;
    const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: shown, is_error: r.status !== 0 }] };
    out({ type: 'user', message: res }); row({ type: 'user', message: res });
    await sleep(80);
    let seen = null; try { seen = JSON.parse(shown); } catch {}
    return seen;
  };
  if (text.trimStart().startsWith('[super ')) return 'Tamam.';
  const head = text.lastIndexOf('<owner-msg') >= 0 ? text.slice(0, text.lastIndexOf('<owner-msg')) : text;
  const said = head.trim().split('\\n').pop() || '';
  if (/ekranı göster/i.test(said)) {
    const pic = await call(['super', 'open', 'image', 'shots/ayarlar.png', '--title', 'Ayarlar ekranı']);
    ids.pic = pic && pic.container && pic.container.id;
    return 'Ayarlar ekranının görüntüsünü sahneye koydum.';
  }
  if (/finans/i.test(said)) {
    const r = await call(['super', 'open', 'web', '--as-is', 'reports/finans.html', '--title', 'Finans: bugün ↔ yeni tasarım'], ${JSON.stringify(GREP)});
    const where = r && r.where;
    if (!where) return 'Finans karşılaştırması bitti, rapor ekranında açık.';
    return where.tab === 'waiting'
      ? 'Finans karşılaştırması bitti. Baktığın ekran yerinde duruyor; rapor yanda kendi sekmesinde noktayla bekliyor, bir tıkla açılır (aşağıdaki kutucuk da açar).'
      : 'Finans karşılaştırması bitti; rapor yanda kendi sekmesinde, bir tıkla açılır.';
  }
  if (/kurum/i.test(said)) {
    const r = await call(['super', 'open', 'web', '--as-is', 'reports/kurum.html', '--title', 'Kurum kârı raporu'], ${JSON.stringify(GREP)});
    const where = r && r.where;
    if (!where) return 'Kurum raporu hazır, rapor ekranında açık.';
    return where.tab === 'waiting'
      ? 'Kurum raporu hazır. Açtığın finans raporu yerinde duruyor; kurum raporu yanda kendi sekmesinde noktayla bekliyor, bir tıkla açılır.'
      : 'Kurum raporu hazır; yanda kendi sekmesinde, bir tıkla açılır.';
  }
  return 'Tamam.';
`;

const REPORT = `<!doctype html><html><head><meta charset="utf-8"><title>Finans</title>
<style>body{font-family:system-ui;margin:0;background:#f7f5ff;color:#1d1640}header{background:#6d4cff;color:#fff;padding:40px 56px}
h1{margin:0;font-size:40px}main{padding:32px 56px;font-size:20px;line-height:1.6}</style></head>
<body><header><h1>Finans: bugün ↔ yeni tasarım</h1><p>3 kritik madde, 7 orta madde</p></header>
<main><ol><li>Dönem seçimi tek aya inmiş</li><li>Hakedişte ders ders liste yok</li><li>Kurum kârındaki uyarı düşmüş</li></ol></main></body></html>`;

async function picture(pw) {
  const browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 800, height: 1200 } });
  await page.setContent('<body style="margin:0;display:grid;place-items:center;height:100vh;background:#ffb347;font:700 56px system-ui;color:#1d1640">Ayarlar ekranı</body>');
  await page.screenshot({ path: join(PROJ, 'shots', 'ayarlar.png') });
  await browser.close();
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'reports'), join(PROJ, 'shots'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'reports', 'finans.html'), REPORT);
  writeFileSync(join(PROJ, 'reports', 'kurum.html'), REPORT.replace(/Finans: bugün ↔ yeni tasarım/g, 'Kurum kârı raporu'));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI, main: MAIN }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

const superState = async (page) => (await pageFetch(page, VAULT, 'GET', '/super/state')).json;
const shot = async (page, name) => { await page.mouse.move(5, 5); await page.waitForTimeout(700); await page.screenshot({ path: join(OUT, name) }); };

async function run(base, pw) {
  const browser = await pw.chromium.launch();
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk');
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'dark');
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  ok('main Super stage opens', await toMainStage(page));
  const s = stage(page, 'main');

  console.log('── 1 the owner puts a picture side by side himself');
  await sayOnStage(page, 'main', 'Ayarlar ekranı göster');
  ok('1 the answer lands', await until(page, async () => (await s.locator('.chat-msg-assistant-row', { hasText: 'görüntüsünü' }).count()) === 1, 30000));
  const pic = (await superState(page)).containers.find((k) => k.kind === 'image');
  const own = await pageFetch(page, VAULT, 'POST', '/super/layout', { view: { mode: 'half', card: pic.id } });
  ok('1 his own side by side is saved', own.status === 200, JSON.stringify(own));
  const st1 = await superState(page);
  ok('1 the view is his', st1.view?.mode === 'half' && st1.view.card === pic.id && st1.view.by === 'owner', JSON.stringify(st1.view));

  console.log('── 2 the Super opens the report, its answer grepped as in the field');
  await sayOnStage(page, 'main', 'Finans karşılaştırması ne durumda?');
  const reply = s.locator('.chat-msg-assistant-row', { hasText: 'Finans karşılaştırması bitti' });
  ok('2 the reply lands', await until(page, async () => (await reply.count()) === 1, 30000));
  const text = await reply.first().innerText();
  ok('2 the reply never says it is open', !/ekranında açık/.test(text) && /kendi sekmesinde/.test(text), text);
  const st2 = await superState(page);
  const web = st2.containers.find((k) => k.kind === 'web');
  ok('2 his picture stays on his panel', st2.view?.mode === 'half' && st2.view.card === pic.id, JSON.stringify(st2.view));
  ok('2 the report waits as its own tab', (st2.presentQueue?.items ?? []).some((i) => i.cards.includes(web?.id)), JSON.stringify(st2.presentQueue));
  ok('2 that tab carries the dot', await until(page, async () => (await page.locator('[data-testid="super-page-tab-dot"]').count()) > 0, 8000));
  const chip = s.locator(`[data-testid="super-turn-cards"] [data-card="${web?.id}"] [data-testid="super-turn-chip"]`);
  ok('3 the report\'s chip is under the reply', await until(page, async () => (await chip.count()) === 1, 10000));
  await chip.first().scrollIntoViewIfNeeded().catch(() => {});
  console.log('   tabs', JSON.stringify(await page.locator('[role="tab"], [data-testid^="super-page-tab"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-testid')}|${e.getAttribute('aria-selected')}|${e.textContent?.trim().slice(0, 40)}`))));
  await shot(page, 'result-1.png');

  console.log('── 4 a click on the chip opens it');
  await chip.first().click();
  ok('4 the report is on his panel', await until(page, async () => {
    const st = await superState(page);
    return (st.view?.mode === 'half' && st.view.card === web.id) || (st.view?.mode === 'present' && (st.view.cards ?? []).includes(web.id));
  }, 10000), JSON.stringify((await superState(page)).view));
  ok('4 its waiting tab left: one tab for the report', await until(page, async () => !((await superState(page)).presentQueue?.items ?? []).some((i) => i.cards.includes(web.id))
    && (await page.getByText('Finans: bugün ↔ yeni tasarım', { exact: true }).locator('xpath=ancestor::*[@role="tab"][1]').count()) <= 1, 8000));
  await page.waitForTimeout(1500);
  await shot(page, 'result-2.png');

  console.log('── 5 his own side by side report stays when the Super opens another page');
  const mine = await pageFetch(page, VAULT, 'POST', '/super/layout', { view: { mode: 'half', card: web.id } });
  ok('5 the finance report is his own side by side', mine.status === 200, JSON.stringify(mine));
  await page.waitForTimeout(800);
  await sayOnStage(page, 'main', 'Kurum raporu ne durumda?');
  const reply5 = s.locator('.chat-msg-assistant-row', { hasText: 'Kurum raporu hazır' });
  ok('5 the reply lands', await until(page, async () => (await reply5.count()) === 1, 30000));
  const text5 = await reply5.first().innerText();
  ok('5 the reply says it waits beside his, never open', !/ekranında açık/.test(text5) && /noktayla bekliyor/.test(text5), text5);
  const st5 = await superState(page);
  const kurum = st5.containers.find((k) => k.kind === 'web' && k.id !== web.id);
  ok('5 his finance report stays on his panel', st5.view?.mode === 'half' && st5.view.card === web.id && st5.view.by === 'owner', JSON.stringify(st5.view));
  ok('5 the new page waits as its own tab', (st5.presentQueue?.items ?? []).some((i) => i.cards.includes(kurum?.id)), JSON.stringify(st5.presentQueue));
  ok('5 that tab carries the dot', await until(page, async () => (await page.locator('[data-testid="super-page-tab-dot"]').count()) > 0, 8000));
  await shot(page, 'result-3.png');
  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await browser.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const pw = await import('playwright');
    await picture(pw);
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    await run(`http://127.0.0.1:${port}`, pw);
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  process.exit(/ 0 failed/.test(summary()) ? 0 : 1);
}

main();
