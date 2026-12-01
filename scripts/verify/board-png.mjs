#!/usr/bin/env node
/**
 * A Super opens a board's exported PNG (owner 2026-12-01: "neden boardu açmıyor da png açıyor").
 * The built app, a stand-in `claude`: the scratch vault has a whiteboard and its `whiteboard
 * export` picture; on hand-over the Super runs `super open image <that png> --present`, the way
 * the kitup Super did. Before the fix the stage shows a frozen picture; after, the live board.
 *
 *   npm run build && OUT_DIR=<dir> SHOT=<name.png> [DC_DIST=<other dist/index.js>] node scripts/verify/board-png.mjs
 *
 * DC_DIST runs another build (a before run); the export picture is always made by THIS build.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { chromium } = createRequire(join(REPO, 'package.json'))('playwright');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-board-png-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'kitup');
const OWN_CLI = join(REPO, 'dist', 'index.js');
const CLI = process.env.DC_DIST || OWN_CLI;
const OUT = process.env.OUT_DIR || join(REPO, 'tmp', 'verify-board-png');
const SHOT = process.env.SHOT || 'board-png.png';
const REPORTS = join(SCRATCH, 'reports.ndjson');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const PNG_REL = '_dream_context/tmp/cro/cro-panosu.png';
const W = 1280; const H = 831;

const STANDIN = `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
let brief = '';
try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'child';
const report = (o) => appendFileSync(${JSON.stringify(REPORTS)}, JSON.stringify({ role, pid: process.pid, t: Date.now(), ...o }) + '\\n');
const cli = (...args) => spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
let inited = false;
function turn(text) {
  if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: 'bp-' + process.pid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
  let said = 'ok';
  if (role === 'super' && text.startsWith('[super handover]')) {
    const r = cli('super', 'open', 'image', ${JSON.stringify(PNG_REL)}, '--title', 'CRO panosu · 1 Ara', '--present');
    report({ kind: 'open', status: r.status, out: (r.stdout || '') + (r.stderr || '') });
    said = 'CRO panosu sahnede.';
  }
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 'bp-' + process.pid });
  report({ kind: 'turn-end' });
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
    if (blocks.length) turn(blocks[0]);
  }
});
`;

const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k))), HOME, DREAMCONTEXT_DESKTOP: '1' });
const run = (cli, args) => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: PROJ, env: env(), encoding: 'utf-8', timeout: 180_000 });
  if (r.status !== 0) throw new Error(`${args.join(' ')} failed: ${(r.stderr || r.stdout).slice(-600)}`);
  return r.stdout;
};

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, '_dream_context', 'tmp', 'cro'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  run(CLI, ['vaults', 'add', 'kitup', PROJ]);
  // The board, and its export picture made by this build (it names the board in its bytes).
  const made = JSON.parse(run(OWN_CLI, ['whiteboard', 'create', 'CRO panosu', '--json']));
  const slug = made.slug ?? 'cro-panosu';
  run(OWN_CLI, ['whiteboard', 'add', slug, 'note', '--title', 'CRO · 1 Ara 2026', '--text', '**Bu hafta ne yaptık**\n\nFiyat testi (T001) kazandı. Ödeme sayfası yeni tasarımda.']);
  run(OWN_CLI, ['whiteboard', 'add', slug, 'note', '--title', 'Aktif testler', '--text', '- T003 Kitu ek satış\n- T004 45+ yaş görseli\n- T005 podcast premium duvarı']);
  run(OWN_CLI, ['whiteboard', 'add', slug, 'todo', '--title', 'Karar bekleyenler', '--item', 'Canlıya al', '--item', 'Test ortamında kalsın']);
  run(OWN_CLI, ['whiteboard', 'export', slug, '--out', PNG_REL]);
  return slug;
}

const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const readNd = (p) => { try { return readFileSync(p, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const until = async (page, fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(250); } return false; };

async function main() {
  const slug = setup();
  const port = await freePort();
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...env(), PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = createWriteStream(join(SCRATCH, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  const base = `http://127.0.0.1:${port}`;
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`${base}/`)).ok) break; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  const browser = await chromium.launch();
  const errors = [];
  let code = 0;
  try {
    const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, locale: 'tr-TR' });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base}/?vault=kitup`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
    await page.addStyleTag({ content: '.announcements-modal-scrim,.sleep-tracker-wrap{display:none!important}' }).catch(() => {});
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*(Chat|Sohbet)\s*\d*\s*$/ }).first();
    if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
    if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat|Sohbet başlat/ }).click().catch(() => {});
    await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0, 90000);
    await page.locator('.chat-cmp-input:visible').first().fill('Merhaba');
    await page.keyboard.press('Enter');
    await until(page, async () => readNd(REPORTS).some((r) => r.role === 'child' && r.kind === 'turn-end'), 60000);
    await page.locator('aside, nav').getByText(/^(Super Agent|Süper Ajan)$/).first().click();
    await page.waitForTimeout(1500);
    const hand = page.getByRole('button', { name: /Start|Wake|Turn on|Hand over|devret/i }).first();
    if (!(await page.locator('[data-super-slot="centre"] .chat-cmp-input').count()) && await hand.count()) await hand.click().catch(() => {});
    const opened = await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'open'), 60000);
    const open = readNd(REPORTS).find((r) => r.kind === 'open');
    console.log(`open ran: ${opened}; exit ${open?.status}; ${String(open?.out ?? '').replace(/\s+/g, ' ').slice(0, 600)}`);
    await page.waitForTimeout(5000);
    const rec = JSON.parse(readFileSync(RECORD, 'utf-8'));
    const cards = (rec.containers ?? []).map((c) => `${c.kind}:${c.ref}:${c.title ?? ''}`);
    console.log(`stage cards: ${JSON.stringify(cards)} (board slug ${slug})`);
    console.log(`view: ${JSON.stringify(rec.view)}`);
    await page.screenshot({ path: join(OUT, SHOT) });
    console.log(`screenshot: ${join(OUT, SHOT)}`);
    if (!opened) code = 1;
  } catch (err) {
    console.log(`FAILED: ${err instanceof Error ? err.stack : err}`);
    code = 1;
  } finally {
    await browser.close().catch(() => {});
    srv.kill();
    for (const e of errors) console.log(`page error: ${e.slice(0, 200)}`);
  }
  process.exit(code);
}
main();
