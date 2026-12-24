#!/usr/bin/env node
/**
 * A Super chat's interim states as quiet lines, on the Mac and the phone (owner 2026-12-24, drawing A).
 *
 *   npm run build && node scripts/verify/super-event-line.mjs
 *
 * One scratch project, one server. The Super's transcript is written up front (the owner's own
 * picture: one job closed then reported, another reported, three jobs in one turn, a `[super owed]`
 * turn that names nothing, a stuck job that went on), the Mac window opens it at 1440x900 and an iPhone 13 at
 * 390x844 mirrors it. Checks on both: one left-aligned 28px line per event, the same job's events
 * joined, "stuck" kept, nothing drawn for the silent turn, a press (and the keyboard) opens it.
 * Then live: a `[super owed]` turn that runs a command shows the Thinking line and no event line; the phone's Thinking line, a background command that lasts (about 35 s) with its
 * output and Stop, the composer's Stop on a running turn, while the Mac keeps its box over the composer.
 *
 * Collects, never fails fast; exit 0 iff all passed. Shots (2x, dark and light): tmp/verify-super-event-line
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openSuper, submit } from './lib/phone-shell.mjs';
import { openSuper as openSuperMac } from './lib/shell-nav.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-super-event-line');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = join(REPO, 'tmp', 'verify-super-event-line');
// DC_BEFORE_CLI=<an older dist/index.js>: the same chat drawn by that version, pictures only, no checks.
const BEFORE = process.env.DC_BEFORE_CLI ?? '';
const CLI = BEFORE || join(REPO, 'dist', 'index.js');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const TRANSCRIPTS = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));

/** Where the stand-in's background command writes, as the CLI does: outside the scratch folder. */
const OUTPUTS = join('/tmp', `claude-${process.getuid()}`, PROJ.replace(/\//g, '-'));

const STANDIN = `#!${process.execPath}
const crypto = require('node:crypto');
const fs = require('node:fs');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const end = (said) => out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
let inited = false; let buf = ''; let held = false;
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } });
      if (o.request && o.request.subtype === 'stop_task') out({ type: 'system', subtype: 'task_notification', task_id: 'bg1', tool_use_id: 'toolu_bg', status: 'stopped', summary: 'Stopped' });
      if (o.request && o.request.subtype === 'interrupt' && held) {
        // As the CLI does (agent-chat.ts, the interrupt branch): the open command is rejected, then the turn ends.
        held = false;
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_long', is_error: true, content: '[Request interrupted by user for tool use]' }] } });
        end('stopped');
      }
      continue;
    }
    if (o.type !== 'user') continue;
    const text = (((o.message && o.message.content) || []).find((b) => b.type === 'text') || {}).text || '';
    fs.appendFileSync(process.env.HOME + '/standin.log', JSON.stringify({ at: Date.now(), text: text.slice(0, 160) }) + '\\n');
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    if (text.startsWith('[super owed]')) {
      out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_owed', name: 'Bash', input: { command: 'npm run lint', description: 'Check the lint' } }] } });
      setTimeout(() => { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_owed', content: [{ type: 'text', text: 'ok' }] }] } }); end('ok'); }, 6000);
      continue;
    }
    if (text.startsWith('DUR:')) { // runs a command until his Stop
      held = true;
      out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_long', name: 'Bash', input: { command: 'npm run long', description: 'A long command' } }] } });
      continue;
    }
    if (!text.startsWith('ARKA:')) { end('ok'); continue; }
    setTimeout(() => {
      out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'npm test', description: 'Run the whole test suite', run_in_background: true } }] } });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: [{ type: 'text', text: 'Command running in background with ID: bg1' }] }] } });
      out({ type: 'system', subtype: 'task_started', task_id: 'bg1', tool_use_id: 'toolu_bg', task_type: 'local_bash', description: 'Run the whole test suite' });
      // Its output, where the CLI streams it (agent-chat.ts backgroundOutputPath).
      const dir = '/tmp/claude-' + process.getuid() + '/' + fs.realpathSync(process.cwd()).replace(/\\//g, '-') + '/' + sid + '/tasks';
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + '/bg1.output', 'Test Files  12 passed\\n');
      say('Testleri arka planda başlattım, bitince yazacağım.'); end('ok');
      // No reply mark on purpose: the server asks again with a live [super owed] turn.
    }, 7000);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

let passed = 0; const fails = [];
const check = (label, cond, detail) => { if (cond) { passed += 1; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { for (const end = Date.now() + ms; Date.now() < end;) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(150); } return false; }
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

const JOBS = {
  dil: [crypto.randomUUID(), "Slack ve Mac'te kalan dil satırları: 722 test geçti, 1 kırmızı düzeltiliyor · sonra kayıt"],
  sunucu: [crypto.randomUUID(), 'Boşta duran test sunucuları bellek dolunca kapansın: kaydedildi, son hâli yeniden inceleniyor'],
  bildirim: [crypto.randomUUID(), 'Bildirim: testler geçti, son tarayıcı kontrolü sırada'],
  yayin: [crypto.randomUUID(), 'Mağaza anahtarını yenileme: senin girişin gerekiyor'],
  klasor: [crypto.randomUUID(), 'Biten işin klasörünü silme yarıda kalmasın: düzeltme yazıldı, testler sırada'],
};

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), TRANSCRIPTS, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN); chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', lightMode: 'off', superAgent: true }));
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'new', drawerOpen: true, drawerExpanded: ['proj'], projectOrder: ['proj'], lastVault: 'proj' }));
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...process.env, HOME }, encoding: 'utf-8' });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the event lines']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

function transcript(sid) {
  let t = Date.now() - 3_600_000;
  const row = (o) => JSON.stringify({ ...o, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: new Date(t += 20_000).toISOString(), sessionId: sid });
  const user = (text) => row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
  const say = (text) => row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  let n = 0;
  const run = (command) => { const id = `toolu_${n += 1}`; return [row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: command } }] } }), row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })]; };
  const event = (...items) => user([`[super events] batch=b${n += 1} items=${items.length}`, ...items.map(([job, kind], i) => `- item=q${n}${i} child=${JOBS[job][0]} event=${kind} status=idle`)].join('\n'));
  return `${[
    user('Günaydın'),
    // A turn with words and no step: its line opens the job alone (280+ characters are always his to read).
    event(['bildirim', 'done']),
    say('**Bildirim düzeltmesi hazır.** Testler geçti, son tarayıcı kontrolü sırada. Kontrol bitince sonucu buraya yazacağım; o zamana kadar senin yapman gereken bir şey yok. Aynı mesaj iki kez gelmiyor, okunmamış sayısı doğru azalıyor ve bildirime dokununca doğru sohbet açılıyor; bunları deneme projesinde tek tek denedim, gerçek telefonda ise henüz denemedim.'),
    user('Durum ne?'),
    say("**Slack ve Mac'te kalan dil satırları henüz kaydedilmedi.** Testler bitti: 722'si geçti, 1'i kırmızı çıktı. Kırmızı olan, izin kartındaki bir satırın Türkçesinin beklenenle aynı olmaması. Bunu düzeltmesi için işe ilettim; yeşil çıkarsa 0.50.14 kurulumuna aday olacak."),
    event(['dil', 'gone']), ...run('git status'), ...run('git log -1'),
    event(['dil', 'done']), ...run('npm test'),
    event(['sunucu', 'done']), ...run('git diff --stat'),
    say("**Boşta duran test sunucularının kapanması kaydedildi, ama Mac'inde henüz yok.** Bellek darken, en az 10 dakikadır kullanılmayan sunucular kapanıyor. Sayfası açık olana ve senin başlattıklarına dokunmuyor. Kısaltılmış sürelerle yapılan deneme doğru sonuç verdi; gerçek sürelerle ve kurulu uygulamada henüz denenmedi, sırası gelince deneyip yazacağım."),
    user('[super owed] debts=1\n- owed=o1502 kind=step ref=o1502'), ...run('git fetch'),
    event(['klasor', 'stuck']), ...run('git status'),
    event(['klasor', 'done']), ...run('git show'),
    event(['yayin', 'owner']), ...run('git log -2'),
    event(['yayin', 'done']), ...run('git log -3'),
    user('[super events] batch=bsf items=1\n- item=qsf event=start-failed'), ...run('git branch'),
    user('[super events] batch=btm items=2\n- item=qt1 team=t1 member=atlas event=done status=done\n- item=qt2 team=t2 member=conor event=stuck status=idle'), ...run('git diff'),
    user('Kalanlar?'),
    say('**Biten işin klasörünü silme:** düzeltme yazıldı ama testleri henüz bitmedi, kaydedilmedi de. İşi yeniden açtım, testlerin yeşil olmasını bekliyor.'),
    event(['bildirim', 'gone'], ['dil', 'done'], ['klasor', 'done']), ...run('npm run lint'), ...run('git status'),
  ].join('\n')}\n`;
}

let server = null; let browser = null;
async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  server = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, stdio: 'ignore',
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
  });
  if (!await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30_000)) throw new Error('dashboard server did not come up');
}
const stopServer = () => new Promise((res) => { if (!server) { res(); return; } server.once('exit', res); server.kill(); });

try {
  const { chromium, devices } = await import('@playwright/test');
  setup();
  const port = await freePort();
  const api = async (path, body = {}) => (await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': 'proj', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json().catch(() => ({}));
  await startServer(port);
  const SUPER = (await api('/api/super/enable', { adopt: [] })).session;
  check('the Super Agent is on', typeof SUPER === 'string');
  await stopServer();
  const rec = JSON.parse(readFileSync(RECORD, 'utf-8'));
  rec.children = Object.fromEntries(Object.values(JOBS).map(([id, brief]) => [id, { sessionId: id, brief, adopted: false, startedAt: Date.now() - 7_200_000, row: 'done', rowAt: Date.now() - 1_800_000 }]));
  writeFileSync(RECORD, JSON.stringify(rec, null, 2));
  writeFileSync(join(TRANSCRIPTS, `${SUPER}.jsonl`), transcript(SUPER));
  await startServer(port);

  browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => { page.on('pageerror', (e) => errors.push(`${who}: ${e}`)); page.on('console', (m) => { if (m.type() === 'error') errors.push(`${who}: ${m.text().slice(0, 200)}`); }); };
  const shoot = async (page, name) => {
    for (const theme of ['dark', 'light']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; document.querySelectorAll('.announcements-modal-scrim').forEach((e) => e.remove()); }, theme);
      await sleep(350);
      await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) });
    }
  };
  /** Every event line drawn: its words, its height and its left edge against the answer above it. */
  const linesOf = (page, scope) => page.evaluate((sel) => {
    const root = [...document.querySelectorAll(`${sel} .chat-scroll-inner`)].find((e) => e.getBoundingClientRect().height > 0);
    const said = root?.querySelector('.chat-msg-assistant-body')?.getBoundingClientRect().left ?? 0;
    return [...(root?.querySelectorAll('[data-testid="super-event-line"]') ?? [])].map((e) => {
      const q = e.querySelector('.quiet-line'); const r = q.getBoundingClientRect(); const tx = e.querySelector('.quiet-line-text');
      return { text: tx.textContent, h: Math.round(r.height), off: Math.round(r.left - said), right: Math.round(r.right), tag: q.tagName, cut: tx.scrollWidth > tx.clientWidth };
    });
  }, scope);
  const EXPECT = [/^Bildirim.* reported back$/, /^Slack ve Mac'te kalan dil satırları reported back$/, /^Boşta duran test sunucuları bellek dolunca kapansın reported back$/, /klasörünü silme yarıda kalmasın is stuck$/, /klasörünü silme yarıda kalmasın reported back$/, /^Mağaza anahtarını yenileme stopped to wait for you$/, /^Mağaza anahtarını yenileme reported back$/, /^A job could not start$/, /^2 jobs reported back, one is stuck$/, /^3 jobs reported back$/];
  const checkLines = (who, lines, width) => {
    check(`${who}: one line per event, one job's events joined, "stuck" kept, nothing for the silent turn`, lines.length === EXPECT.length && EXPECT.every((re, i) => re.test(lines[i].text)), JSON.stringify(lines));
    check(`${who}: each line 28px, flush left with the words, inside the screen`, lines.every((l) => l.h === 28 && Math.abs(l.off) <= 2 && l.right <= width), JSON.stringify(lines));
  };

  console.log('\n── the Mac');
  const macCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-US' });
  await markAnnouncementsSeen(macCtx, `http://127.0.0.1:${port}`);
  const mac = await macCtx.newPage(); watch(mac, 'mac');
  await mac.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  // One surface's failure never hides the other's: its picture is kept and the run goes on.
  const surface = async (page, who, fn) => { try { await fn(); } catch (e) { check(`${who}: its part completed`, false, String(e?.stack ?? e).slice(0, 700)); await page.screenshot({ path: join(SHOTS, `zz-${who}.png`) }).catch(() => {}); } };
  const views = async (page, root, name) => {
    // The owner's own moment, then the lines that need him, at the same place in both versions.
    for (const [n, words] of [['a', 'Boşta duran test sunucularının'], ['b', 'Kalanlar?']]) {
      await page.locator(`${root} .chat-scroll-inner`).locator('visible=true').getByText(words).first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await sleep(400);
      await shoot(page, `${name}-${n}`);
    }
  };
  const when = BEFORE ? 'once' : 'sonra';
  const centre = mac.locator('.super-centre');
  await surface(mac, 'mac', async () => {
  await openSuperMac(mac);
  await until(async () => (await centre.locator('[data-testid="super-event-line"]').count()) >= EXPECT.length, 25_000);
  await sleep(800);
  await views(mac, '.super-centre', `mac-${when}`);
  if (!BEFORE) {
  checkLines('Mac', await linesOf(mac, '.super-centre'), 1440);
  check('Mac: no old bubble, no empty chip', (await centre.locator('.super-event-chip').count()) === 0);
  await centre.locator('[data-testid="super-event-line"]').nth(1).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await shoot(mac, 'mac-1-lines');
  const first = centre.locator('[data-testid="super-event-line"]').nth(1);
  await first.locator('button.quiet-line').focus();
  await sleep(300);
  const keyTop = await first.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  await mac.keyboard.press('Enter');
  check('Mac: Enter opens the job with its note, and the steps of BOTH its events', await until(async () => (await first.getAttribute('data-expanded')) === 'true'
    && (await first.getByTestId('super-event-job').innerText()).includes('722 test geçti') && (await centre.locator('.super-steps').count()) >= 1, 5000));
  check('Mac: opened, it is still one line of its job', (await linesOf(mac, '.super-centre')).length === EXPECT.length);
  await sleep(600);
  const topOf = (line) => line.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const stays = async (line, from) => { const to = await topOf(line); return [Math.abs(to - from) <= 2, `top ${from} -> ${to}`]; };
  check('Mac: opened from the keyboard, the line stays where it was', ...await stays(first, keyTop));
  await shoot(mac, 'mac-2-open');
  await mac.keyboard.press('Enter');
  check('Mac: Enter again closes it', await until(async () => (await first.getAttribute('data-expanded')) === null && (await first.getByTestId('super-event-jobs').count()) === 0, 5000));
  // The same with a line that has no step under it: from the end, the keyboard brings it into view.
  const bare = centre.locator('[data-testid="super-event-line"]').first();
  // His own wheel to the end: the only thing that makes the view follow again after the press above.
  const scroller = centre.locator('.chat-scroll').first();
  await scroller.hover();
  await until(async () => { await mac.mouse.wheel(0, 400); return scroller.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight <= 2); }, 10_000);
  await sleep(900);
  await bare.locator('button.quiet-line').focus();
  await sleep(300);
  const bareTop = await topOf(bare);
  await mac.keyboard.press('Enter');
  await sleep(900);
  const [bareStays, bareAt] = await stays(bare, bareTop);
  check('Mac: a line with no step opens from the keyboard and stays where it was', bareStays && (await bare.getByTestId('super-event-job').count()) === 1 && (await bare.getAttribute('data-expanded')) === null, bareAt);
  await mac.keyboard.press('Enter');
  // The way he does it: from the end, the wheel up to the line, a click.
  await centre.locator('.chat-scroll').first().evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await sleep(500);
  await centre.locator('.chat-scroll').first().hover();
  await until(async () => { if (await topOf(first) > 200) return true; await mac.mouse.wheel(0, -120); return false; }, 15_000);
  await sleep(900);
  const wheelTop = await topOf(first);
  await first.locator('button.quiet-line').click();
  await sleep(900);
  check('Mac: scrolled up with the wheel and clicked, the line opens and stays where it was', (await first.getAttribute('data-expanded')) === 'true' && (await stays(first, wheelTop))[0], (await stays(first, wheelTop))[1]);
  await first.locator('button.quiet-line').click();
  // At the very end, where the view follows: a long list opened there leaves the pressed line in place.
  const lastLine = centre.locator('[data-testid="super-event-line"]').last();
  await scroller.hover();
  await until(async () => { await mac.mouse.wheel(0, 400); return scroller.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight <= 2); }, 10_000);
  await sleep(900);
  const endTop = await topOf(lastLine);
  await lastLine.locator('button.quiet-line').click();
  await sleep(900);
  const grew = await scroller.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
  const [endStays, endAt] = await stays(lastLine, endTop);
  check('Mac: at the end of the chat, a long list opens in place and the view does not jump', endStays && grew > 48, `${endAt}, below the view ${grew}px`);
  await shoot(mac, 'mac-4-open-at-end');
  await lastLine.locator('button.quiet-line').click();
  }
  });

  console.log('\n── the phone');
  await api('/api/handsfree/mac/setup');
  await api('/api/handsfree/mac/start', { vaults: ['proj'] });
  const qr = (await api('/api/handsfree/mac/qr')).url;
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage(); watch(phone, 'phone');
  await surface(phone, 'phone', async () => {
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await until(() => drawerShown(phone), 20_000);
  await openSuper(phone);
  const vis = (sel) => phone.locator(`${sel}:visible`);
  await until(async () => (await vis('[data-testid="super-event-line"]').count()) >= EXPECT.length, 25_000);
  await sleep(800);
  await views(phone, '', `telefon-${when}`);
  if (BEFORE) return;
  await vis('.chat-scroll').first().evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await sleep(500);
  checkLines('phone', await linesOf(phone, ''), 390);
  const three = vis('[data-testid="super-event-line"]').last();
  await shoot(phone, 'phone-1-lines');
  await three.locator('button.quiet-line').tap();
  check('phone: a tap lists the three jobs and offers the steps', await until(async () => (await three.locator('.quiet-line-row').count()) === 4 && (await three.getByTestId('super-event-steps').count()) === 1, 4000));
  await shoot(phone, 'phone-2-open');
  await three.getByTestId('super-event-steps').tap();
  check('phone: "Show what Super did" opens the steps', await until(async () => (await three.getAttribute('data-expanded')) === 'true', 4000));
  await three.getByTestId('super-event-steps').tap();
  await three.locator('button.quiet-line').tap();

  console.log('\n── live: thinking, then a background command that lasts');
  const box = vis('.chat-cmp-input').first();
  await box.click(); await box.fill('ARKA: testleri başlat'); await sleep(150); await submit(phone);
  check('phone: one Thinking line, a dot in the header, the composer keeps its idle words', await until(async () => (await vis('.super-steps[data-live]').count()) === 1 && (await vis('.pg-nav-id-dot').count()) === 1, 6000)
    && !/working/i.test(await box.getAttribute('placeholder') ?? ''));
  await sleep(1500);
  await shoot(phone, 'phone-3-thinking');
  await until(async () => (await vis('.chat-pane').first().innerText()).includes('arka planda başlattım'), 15_000);
  const startedAt = Date.now();
  await sleep(1500);
  const macBelow = await centre.locator('.chat-scroll').first().evaluate((e) => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight));
  check('Mac: the long list closed again, the view follows new words at the end', macBelow <= 48 && (await centre.innerText()).includes('arka planda başlattım'), `below the view ${macBelow}px`);
  const owedLive = await until(async () => (await vis('.super-steps[data-live]').count()) === 1 && (await centre.locator('.super-steps[data-live]').count()) === 1, 15_000);
  // The hand-over's own news ("Chats handed over") is a real line; the [super owed] turn may add none.
  const ownLines = (lines) => lines.filter((l) => !/handed over/i.test(l.text));
  const [phoneLines, macLines] = [ownLines(await linesOf(phone, '')), ownLines(await linesOf(mac, '.super-centre'))];
  check('a live [super owed] turn running a command: the Thinking line on both, and no event line of its own', owedLive
    && phoneLines.length === EXPECT.length && macLines.length === EXPECT.length, JSON.stringify({ owedLive, phoneLines, macLines }));
  await shoot(phone, 'phone-6-owed-turn');
  // The turn is over: its one command must not stay behind as "1 step · 6 s" about nothing.
  const over = await until(async () => (await vis('.super-steps[data-live]').count()) === 0 && (await centre.locator('.super-steps[data-live]').count()) === 0, 20_000);
  await sleep(800);
  const left = async (loc) => loc.evaluateAll((els) => { const at = els.map((e) => e.closest('.chat-scroll-inner')).find(Boolean); const all = [...(at?.querySelectorAll('.chat-msg-assistant-body, .super-steps') ?? [])]; const said = all.findLastIndex((e) => e.textContent.includes('arka planda başlattım')); return all.slice(said + 1).filter((e) => e.classList.contains('super-steps') && !e.hasAttribute('data-live')).map((e) => e.textContent); });
  const [phoneLeft, macLeft] = [await left(vis('.super-steps, .chat-msg-assistant-body')), await left(centre.locator('.super-steps, .chat-msg-assistant-body'))];
  check('the finished [super owed] turn leaves no step label behind, on either screen', over && phoneLeft.length === 0 && macLeft.length === 0, JSON.stringify({ over, phoneLeft, macLeft }));
  check('phone: a young command draws nothing, and no box over the composer', (await vis('[data-testid="pg-now-line"]').count()) === 0 && !(await vis('.chat-pane').first().innerText()).includes('background shell'));
  check('Mac: the box over the composer stays', await until(async () => /background shell/.test(await centre.innerText()), 5000));
  await shoot(mac, 'mac-3-background');
  check('phone: once it lasts it is one line', await until(async () => (await vis('[data-testid="pg-now-line"]').count()) === 1, 40_000) && Date.now() - startedAt > 25_000);
  await shoot(phone, 'phone-4-background');
  await vis('[data-testid="pg-now-line"]').tap();
  const stop = phone.getByRole('button', { name: /^Stop/ }).last();
  check('phone: a tap opens its output, with Stop', await until(async () => await stop.isVisible() && (await phone.locator('body').innerText()).includes('12 passed'), 6000));
  await shoot(phone, 'phone-5-output');
  const stopName = await stop.evaluate((e) => `${e.className} · ${e.textContent}`);
  await stop.tap();
  check('phone: Stop ends it and the line goes', await until(async () => (await phone.locator('[data-testid="pg-now-line"]').count()) === 0, 8000), stopName);
  // The composer's own Stop ends the running turn on the Mac, not only on this screen.
  await vis('.chat-slideover-close').first().tap();
  await until(async () => (await vis('.chat-slideover-panel').count()) === 0, 8000);
  await box.click(); await box.fill('DUR: uzun iş'); await sleep(150); await submit(phone);
  const turnStop = vis('.chat-cmp-send.is-stop').first();
  const ran = await until(async () => await turnStop.isVisible() && (await centre.locator('.super-steps[data-live]').count()) === 1, 10_000);
  const state = async () => ({ ran, box: await box.inputValue().catch(() => null), stop: await vis('.chat-cmp-send.is-stop').count(), phoneLive: await vis('.super-steps[data-live]').count(), macLive: await centre.locator('.super-steps[data-live]').count(), got: readFileSync(join(HOME, 'standin.log'), 'utf-8').trim().split('\n').slice(-3) });
  const began = await state();
  await shoot(phone, 'phone-7-turn');
  if (ran) await turnStop.tap();
  check('phone: the composer\'s Stop ends the running turn, on both screens', ran && await until(async () => (await vis('.chat-cmp-send.is-stop').count()) === 0
    && (await vis('.super-steps[data-live]').count()) === 0 && (await centre.locator('.super-steps[data-live]').count()) === 0, 10_000), JSON.stringify({ began, after: await state() }));

  });

  if (!BEFORE) check('no console error', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (err) {
  check('the run completed', false, String(err?.stack ?? err).slice(0, 700));
} finally {
  await browser?.close().catch(() => {});
  await stopServer();
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUTPUTS, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${fails.length} failed${fails.length ? `:\n  - ${fails.join('\n  - ')}` : ''}\nscreenshots: ${SHOTS}`);
process.exit(fails.length ? 1 : 0);
