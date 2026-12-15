#!/usr/bin/env node
/**
 * A presented picture fills its box (owner 2026-12-03, screenshot of a presentation of eight
 * phone screens: "the first is big, the second and third stay small"). In the Super stage's
 * presentation, Single view, every picture is drawn as large as its box allows, its ratio kept:
 * a small file is scaled UP the same way a large one is scaled down. Side by side keeps both
 * pictures whole and inside their halves.
 *
 *   npm run build && node scripts/verify/super-sunum-resim-boyu.mjs [outDir]
 *
 * The real dashboard server from dist (scratch HOME) and a stand-in `claude` that plays main Super
 * and runs the REAL `dreamcontext super open image … --present`. Eight portrait phone screens of
 * DIFFERENT pixel sizes (a 3x export, 1x exports, a tiny one): each is stepped to with → and its
 * drawn size measured against the box it sits in. 1440x900 (VERIFY_WIDTH / VERIFY_HEIGHT set
 * another window), light and dark. No tokens.
 * Screenshots: <outDir>/<n>-<theme>.png. Exit 0 iff every check passes.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, sayOnStage, stage, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-super-sunum-resim-boyu-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'pocket-ledger';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'super-sunum-resim-boyu'));

// [name, css width, css height, device scale]: the file's pixels are width*scale x height*scale.
const SHOTS = [
  ['phone-detail-1', 393, 852, 3],
  ['phone-detail-2', 393, 852, 1],
  ['phone-detail-3', 180, 390, 1],
  ['phone-ticket', 393, 852, 2],
  ['phone-finish-1', 90, 200, 1],
  ['phone-finish-2', 393, 852, 1],
  ['phone-streak', 393, 852, 3],
  ['phone-detail-4', 300, 650, 1],
];
const REFS = SHOTS.map(([n]) => `shots/${n}.png`);

const MAIN = `
  const call = async (args) => {
    const id = 'toolu_' + Math.random().toString(36).slice(2);
    const input = { command: 'dreamcontext ' + args.join(' '), description: 'Stage' };
    const use = { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] };
    out({ type: 'assistant', message: use }); row({ type: 'assistant', message: use });
    const r = cli(...args);
    const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.out, is_error: r.status !== 0 }] };
    out({ type: 'user', message: res }); row({ type: 'user', message: res });
    await sleep(80);
    return r.json;
  };
  if (text.trimStart().startsWith('[super ')) return 'Tamam.';
  const head = text.lastIndexOf('<owner-msg') >= 0 ? text.slice(0, text.lastIndexOf('<owner-msg')) : text;
  const said = head.trim().split('\\n').pop() || '';
  if (/ekranları göster/i.test(said)) {
    await call(['super', 'open', 'image', ${REFS.map((r) => JSON.stringify(r)).join(', ')}, '--present']);
    return 'Sekiz ekran sunumda.';
  }
  return 'Tamam.';
`;

const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

async function pictures(pw) {
  const browser = await pw.chromium.launch();
  for (const [name, w, h, k] of SHOTS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: k });
    const p = await ctx.newPage();
    await p.setContent(`<body style="margin:0;height:100vh;background:#fff;font:600 ${Math.max(8, w / 16)}px system-ui;color:#1d1640">
      <div style="padding:6% 8%;display:flex;justify-content:space-between"><span>09:41</span><span>●●●</span></div>
      <div style="margin:8% 25%;height:28%;background:#e4e4ea;border-radius:6px"></div>
      <div style="margin:0 20%;height:3%;background:#d9d9e0;border-radius:4px"></div>
      <p style="text-align:center;margin-top:10%">${name}</p></body>`);
    await p.screenshot({ path: join(PROJ, 'shots', `${name}.png`) });
    await ctx.close();
  }
  await browser.close();
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'shots'), OUT]) mkdirSync(d, { recursive: true });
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

/** Every picture drawn in the presentation now: its file, the box it sits in, and the size the
 *  picture itself is drawn at (object-fit contain letterboxes inside the element's box). */
const drawn = (s) => s.locator('img.viewer-media').evaluateAll((els) => els.flatMap((img) => {
  const r = img.getBoundingClientRect();
  if (r.width < 2 || r.height < 2 || !img.naturalWidth) return [];
  const box = (img.closest('.super-zoom-stage') ?? img.parentElement).getBoundingClientRect();
  if (box.width < 2 || box.height < 2) return [];
  const fit = getComputedStyle(img).objectFit;
  const k = fit === 'contain' ? Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight) : r.width / img.naturalWidth;
  const w = img.naturalWidth * k;
  const h = img.naturalHeight * k;
  return [{
    file: (decodeURIComponent(img.currentSrc || img.src).match(/shots\/([^&?]+)/) ?? [])[1] ?? img.src,
    natural: `${img.naturalWidth}x${img.naturalHeight}`,
    box: `${Math.round(box.width)}x${Math.round(box.height)}`,
    drawn: `${Math.round(w)}x${Math.round(h)}`,
    // 1 = the picture reaches the box's edge on its limiting side.
    fill: Math.max(w / box.width, h / box.height),
    inside: w <= box.width + 1 && h <= box.height + 1,
    ratioKept: Math.abs(w / h - img.naturalWidth / img.naturalHeight) < 0.02,
  }];
}));

async function run(base, pw) {
  const browser = await pw.chromium.launch();
  const context = await browser.newContext({ viewport: { width: Number(process.env.VERIFY_WIDTH) || 1440, height: Number(process.env.VERIFY_HEIGHT) || 900 } });
  await markAnnouncementsSeen(context, base);
  const p = await context.newPage();
  const watch = watchPage(p, 'desk');
  await p.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(p, 'dark');
  await p.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(100); }
  ok('main Super stage opens', await toMainStage(p));
  const s = stage(p, 'main');
  await sayOnStage(p, 'main', 'Telefon ekranları göster');
  ok('the eight pictures are presented', await until(p, async () => (await p.locator('[data-testid="present-pos"]').first().textContent().catch(() => ''))?.includes('/ 8'), 30000));
  await p.locator('[data-testid="present-single"]').first().click().catch(() => {});
  await p.mouse.move(5, 5);

  console.log('── Single: each picture, stepped to with →');
  for (let i = 0; i < SHOTS.length; i++) {
    const name = SHOTS[i][0];
    const pos = await p.locator('[data-testid="present-pos"]').first().textContent();
    const shown = await until(p, async () => (await drawn(s)).some((d) => d.file === `${name}.png`), 10000);
    await p.waitForTimeout(500);
    const all = await drawn(s);
    const d = all.find((x) => x.file === `${name}.png`);
    console.log(`   ${pos?.trim()} ${name}`, JSON.stringify(d));
    ok(`${i + 1} ${name} is drawn`, shown && !!d, JSON.stringify(all));
    if (d) {
      ok(`${i + 1} ${name} (${d.natural}) fills its box (drawn ${d.drawn} in ${d.box})`, d.fill > 0.97, d.fill.toFixed(3));
      ok(`${i + 1} ${name} stays whole inside its box, ratio kept`, d.inside && d.ratioKept, JSON.stringify(d));
    }
    if (i < 3) for (const theme of ['dark', 'light']) { await applyTheme(p, theme); await p.waitForTimeout(300); await p.screenshot({ path: join(OUT, `single-${i + 1}-${theme}.png`) }); }
    await applyTheme(p, 'dark');
    if (i < SHOTS.length - 1) { await p.keyboard.press('ArrowRight'); await p.waitForTimeout(300); }
  }

  console.log('── Side by side');
  await p.locator('[data-testid="present-thumb"]').nth(1).click().catch(() => {});
  await p.locator('[data-testid="present-pair"]').first().click();
  ok('two pictures side by side', await until(p, async () => (await drawn(s)).length >= 2, 10000));
  await p.waitForTimeout(800);
  const pair = await drawn(s);
  console.log('   pair', JSON.stringify(pair));
  ok('side by side: both pictures whole inside their own boxes, ratio kept', pair.length >= 2 && pair.every((d) => d.inside && d.ratioKept), JSON.stringify(pair));
  ok('side by side: both pictures fill their halves', pair.length >= 2 && pair.every((d) => d.fill > 0.97), JSON.stringify(pair.map((d) => d.fill.toFixed(3))));
  for (const theme of ['dark', 'light']) { await applyTheme(p, theme); await p.waitForTimeout(300); await p.screenshot({ path: join(OUT, `pair-${theme}.png`) }); }

  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await browser.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const pw = await import('playwright');
    await pictures(pw);
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    await run(`http://127.0.0.1:${port}`, pw);
  } catch (e) { console.log('CRASH', String(e?.stack ?? e).slice(0, 600)); ok('ran to the end', false, e?.stack ?? e); }
  finally {
    srv?.kill();
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* left in tmp */ }
  }
  console.log(`\n${summary()}\nscreenshots: ${OUT}`);
  process.exit(/ 0 failed/.test(summary()) ? 0 : 1);
}

main();
