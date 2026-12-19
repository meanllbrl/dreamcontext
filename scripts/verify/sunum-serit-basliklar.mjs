#!/usr/bin/env node
/**
 * The presentation strip names each picture by what tells it apart (owner 2026-12-10, "burada
 * yazılan başlıklar berbat şekilde gözükmüyor"): three pictures titled "Paketlerim · bugün",
 * "Paketlerim · öneri: liste", "Paketlerim · öneri: paket detayı" in a group named "Images N"
 * show "Bugün", "Öneri: liste", "Öneri: paket detayı" under real small pictures, never three
 * "Paketlerim · …" stubs over grey boxes. Light and dark, 1800 px wide at 2x (the owner's
 * screenshot width).
 *
 *   npm run build && node scripts/verify/sunum-serit-basliklar.mjs [outDir]
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, sayOnStage, stage, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-sunum-serit-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'sunum-serit-basliklar'));
const PICS = ['bugun', 'liste', 'detay'];
const TITLES = 'Paketlerim · bugün|Paketlerim · öneri: liste|Paketlerim · öneri: paket detayı';
const WANT = ['Bugün', 'Öneri: liste', 'Öneri: paket detayı'];

const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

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
  if (/göster/i.test(said)) {
    await call(['super', 'open', 'image', ${PICS.map((n) => JSON.stringify(`shots/${n}.png`)).join(', ')}, '--titles', ${JSON.stringify(TITLES)}, '--present']);
    return 'Paketlerim önce sonrası önünde.';
  }
  return 'Tamam.';
`;

async function pictures(pw) {
  const browser = await pw.chromium.launch();
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const [i, name] of PICS.entries()) {
    await p.setContent(`<body style="margin:0;height:100vh;background:#f4f4f7;font:600 20px system-ui;color:#1d1640">
      <div style="padding:60px 20px 16px;font-size:28px;font-weight:700">Paketlerim</div>
      ${[0, 1, 2].map((k) => `<div style="margin:12px 16px;padding:18px;border-radius:14px;background:hsl(${i * 110 + k * 20},70%,${70 + k * 6}%)">Paket ${k + 1}</div>`).join('')}
    </body>`);
    await p.screenshot({ path: join(PROJ, 'shots', `${name}.png`) });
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

/** What the strip shows: each thumb's label text, whether it is cut, and its picture's state. */
const strip = (p) => p.evaluate(() => [...document.querySelectorAll('[data-testid="present-thumb"]')].map((b) => {
  const label = b.querySelector('.present-thumb-label');
  const img = b.querySelector('.present-thumb-pic img');
  return {
    label: label?.textContent ?? '',
    cut: !!label && (label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1),
    img: img ? { loaded: img.complete && img.naturalWidth > 0, w: Math.round(img.getBoundingClientRect().width), h: Math.round(img.getBoundingClientRect().height) } : null,
  };
}));

async function run(base, pw) {
  const browser = await pw.chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2 });
  await markAnnouncementsSeen(context, base);
  const p = await context.newPage();
  const watch = watchPage(p, 'desk');
  await p.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(p, 'dark');
  await p.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(100); }
  ok('main Super stage opens', await toMainStage(p));
  const s = stage(p, 'main');
  await sayOnStage(p, 'main', 'Paketlerim önce sonrayı göster');
  ok('the answer lands', await until(p, async () => (await s.locator('.chat-msg-assistant-row', { hasText: 'önünde' }).count()) >= 1, 30000));
  const shown = async () => (await p.locator('[data-testid="present-thumbs"]:visible').count()) > 0;
  ok('the presentation is open', await until(p, async () => {
    if (await shown()) return true;
    await s.locator('[data-testid="super-turn-chip"]').first().click({ force: true }).catch(() => {});
    await p.waitForTimeout(600);
    return shown();
  }, 15000));
  await p.mouse.move(5, 5);
  await until(p, async () => (await strip(p)).every((t) => t.img?.loaded), 8000);
  await p.waitForTimeout(800);
  for (const theme of ['dark', 'light']) {
    await applyTheme(p, theme);
    await p.waitForTimeout(700);
    const st = await strip(p);
    console.log(`   ${theme}`, JSON.stringify(st));
    ok(`${theme}: three thumbs`, st.length === 3, JSON.stringify(st));
    ok(`${theme}: each label is the part that tells it apart`, WANT.every((w, i) => st[i]?.label === w), st.map((t) => t.label).join(' | '));
    ok(`${theme}: no label is cut`, st.every((t) => !t.cut), JSON.stringify(st));
    ok(`${theme}: every thumb draws its picture`, st.every((t) => t.img?.loaded && t.img.w > 0 && t.img.h > 0), JSON.stringify(st));
    await p.screenshot({ path: join(OUT, `serit-${theme}.png`) });
  }
  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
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
  console.log(`\nscreenshots: ${OUT}`);
  process.exit(/ 0 failed/.test(summary()) ? 0 : 1);
}

main();
