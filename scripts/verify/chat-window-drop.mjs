#!/usr/bin/env node
/**
 * A file dropped on a chat window's composer attaches, the same as on the Super's (owner,
 * Telegram 2026-12-09: "Chat window'daki composer'a sürükle bırakta dosya alamıyor ama super'de
 * alıyor"). New shell, real dashboard from this checkout's dist, scratch HOME, a stand-in
 * `claude` (no tokens), fictional project "acme" with two chat windows and a Super.
 *
 *   npm run build && node scripts/verify/chat-window-drop.mjs --out <dir>
 *
 * Checks: a drop on chat window Alpha's composer becomes a picture chip and a file chip THERE;
 * a drop on window Beta's composer lands in Beta (not Alpha); a drop on the Super's composer
 * still lands in the Super; and the owner's case: a chat PARKED under machine load (its process
 * stopped, the transcript and the composer still drawn) takes a drop as chips too, which go out
 * with the message that wakes it. Parking is forced the way scripts/verify/chat-park.mjs does
 * (DREAMCONTEXT_PARK_*). Screenshots in --out. Exit 1 on a failed check.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pw = require('playwright');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = resolve(arg('cli', join(REPO, 'dist', 'index.js')));
const OUT = resolve(arg('out', join(REPO, 'tmp', 'verify-chat-window-drop')));
const ENGINE = arg('engine', 'chromium');
const SCRATCH = join(tmpdir(), `dc-chat-window-drop-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ACME = join(SCRATCH, 'acme');
const fails = [];
const ok = (label, cond, detail) => { console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail ? `\n      ${String(detail).slice(0, 900)}` : ''}`); if (!cond) fails.push(label); return !!cond; };
mkdirSync(OUT, { recursive: true });

const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
out({ type: 'system', subtype: 'init', session_id: 'v-' + process.pid, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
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
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 'v-' + process.pid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('DREAMCONTEXT_'))), HOME, DREAMCONTEXT_DESKTOP: '1' });

rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(join(ACME, '_dream_context', 'state'), { recursive: true });
spawnSync('git', ['-C', ACME, 'init', '-q']);
mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN);
chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true }));
writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'new', drawerOpen: true, drawerExpanded: ['acme'], projectOrder: ['acme'], lastVault: 'acme' }));
spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme', ACME], { cwd: ACME, env: env() });
const superId = randomUUID();
writeFileSync(join(ACME, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({ v: 1, session: superId, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] }));
writeFileSync(join(ACME, '_dream_context', 'state', '.agent-sessions.json'), JSON.stringify({
  sessions: [
    { title: 'Alpha', kind: 'chat', sessionId: randomUUID(), pane: 0, active: true, window: 'w0', size: 1 },
    { title: 'Beta', kind: 'chat', sessionId: randomUUID(), pane: 1, active: true, window: 'w1', size: 1 },
    { title: 'Gamma', kind: 'chat', sessionId: randomUUID(), pane: 2, active: true, window: 'w2', size: 1 },
  ],
  activePane: 0, chatPermissionMode: 'auto',
  windows: [{ id: 'w0', name: 'Alpha', activePane: 0 }, { id: 'w1', name: 'Beta', activePane: 1 }, { id: 'w2', name: 'Gamma', activePane: 2 }], generation: 1,
}));

/** Drop a PNG and a text file on the element under `selector`, the way the OS hands them over. */
const dropFiles = (page, selector, tag) => page.evaluate(async ([sel, t]) => {
  const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0);
  if (!el) return 'no target';
  const cv = document.createElement('canvas'); cv.width = 120; cv.height = 80;
  const g = cv.getContext('2d'); g.fillStyle = '#2471a3'; g.fillRect(0, 0, 120, 80);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], `${t}.png`, { type: 'image/png' }));
  dt.items.add(new File([`notes for ${t}\n`], `${t}.txt`, { type: 'text/plain' }));
  const r = el.getBoundingClientRect();
  const at = { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true, composed: true, dataTransfer: dt };
  el.dispatchEvent(new DragEvent('dragenter', at));
  const over = new DragEvent('dragover', at);
  el.dispatchEvent(over);
  const drop = new DragEvent('drop', at);
  el.dispatchEvent(drop);
  return { overTaken: over.defaultPrevented, dropTaken: drop.defaultPrevented };
}, [selector, tag]);

/** The chips on screen, by name: picture chips in a composer's text, file chips in its row. */
const held = (page) => page.evaluate(() => {
  const shown = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length > 0).map((m) => m.textContent.trim());
  return [{ pics: shown('.chat-cmp-hl mark.chat-cmp-hl-img'), files: shown('.chat-cmp-attachments .chat-cmp-attachment-file') }];
});
const holds = async (page, tag) => { const all = (await held(page)).flatMap((h) => [...h.pics, ...h.files]); return all.some((n) => n.includes(`${tag}.png`)) && all.some((n) => n.includes(`${tag}.txt`)); };
const anyChip = async (page, tag) => JSON.stringify(await held(page)).includes(tag);
const until = async (page, fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); } return false; };

const PORT = Number(arg('port', 45871));
const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
const PARK = { DREAMCONTEXT_PARK_PRESSURE: 'hard', DREAMCONTEXT_PARK_IDLE_MS: '1500', DREAMCONTEXT_PARK_SWEEP_MS: '1000', DREAMCONTEXT_PARK_FOCUS_MS: '1000' };
const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(PORT)], { cwd: ACME, env: { ...env(), PATH, ...PARK }, stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) break; } catch { /* up soon */ }
  await new Promise((r) => setTimeout(r, 300));
}

const browser = await pw[ENGINE].launch();
const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await ctx.addInitScript(() => { localStorage.setItem('dreamcontext-announcements-seen-all', '1'); });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon|Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  p.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await p.route('**/api/onboarding/readiness**', async (r) => { const res = await r.fetch(); const j = await res.json(); await r.fulfill({ json: { ...j, ready: true } }); });
  await p.goto(`http://127.0.0.1:${PORT}/?vault=acme`);
  await p.waitForTimeout(2500);
  const gotIt = p.getByRole('button', { name: 'Got it' });
  if (await gotIt.isVisible().catch(() => false)) await gotIt.click();
  await p.keyboard.press('Escape');
  const shot = (name) => p.screenshot({ path: join(OUT, `${name}.png`) });
  const row = (id) => p.locator(`[data-testid="drawer-window-row"][data-window-id="${id}"]`);
  const visibleInput = () => p.locator('.chat-cmp-input:visible');

  console.log('── chat window Alpha');
  await row('w0').click();
  ok('Alpha opens with a composer', await until(p, async () => (await visibleInput().count()) > 0, 20000));
  await p.waitForTimeout(800);
  const r1 = await dropFiles(p, '.chat-cmp-input', 'alpha-drop');
  ok('a drop on the chat composer is taken', r1?.dropTaken === true, JSON.stringify(r1));
  ok('the dropped picture and file attach in the chat composer', await until(p, () => holds(p, 'alpha-drop')), JSON.stringify(await held(p)));
  await p.waitForTimeout(400);
  await shot('01-chat-window-drop');

  console.log('── chat window Beta');
  await row('w1').click();
  await p.waitForTimeout(1500);
  const r2 = await dropFiles(p, '.chat-cmp-input', 'beta-drop');
  ok('a drop on Beta\'s composer is taken', r2?.dropTaken === true, JSON.stringify(r2));
  ok('the files attach in Beta', await until(p, () => holds(p, 'beta-drop')), JSON.stringify(await held(p)));
  ok('…and not in Alpha (not on screen)', !(await anyChip(p, 'alpha-drop')), JSON.stringify(await held(p)));
  await shot('02-chat-window-beta-drop');

  console.log('── the Super');
  await p.locator('[data-drawer-project="acme"] [data-testid="drawer-super-row"]').first().click();
  ok('the Super stage opens with a composer', await until(p, async () => (await visibleInput().count()) > 0 && !(await anyChip(p, 'beta-drop')), 20000));
  await p.waitForTimeout(800);
  const r3 = await dropFiles(p, '.chat-cmp-input', 'super-drop');
  ok('a drop on the Super composer is taken', r3?.dropTaken === true, JSON.stringify(r3));
  ok('the files attach in the Super composer', await until(p, () => holds(p, 'super-drop')), JSON.stringify(await held(p)));
  await shot('03-super-drop');

  console.log('── back on Alpha: its chips stayed there');
  await row('w0').click();
  await p.waitForTimeout(1500);
  ok('Alpha still holds its own drop, and not the Super\'s', (await holds(p, 'alpha-drop')) && !(await anyChip(p, 'super-drop')), JSON.stringify(await held(p)));

  console.log('── a drop on Alpha after the Super was on screen');
  const r4 = await dropFiles(p, '.chat-cmp-input', 'alpha-after-super');
  ok('the drop is taken', r4?.dropTaken === true, JSON.stringify(r4));
  ok('the files attach in Alpha, the chat on screen', await until(p, () => holds(p, 'alpha-after-super')), JSON.stringify(await held(p)));
  await shot('04-chat-window-drop-after-super');
  await p.locator('[data-drawer-project="acme"] [data-testid="drawer-super-row"]').first().click();
  await p.waitForTimeout(1500);
  ok('…and not in the Super', !(await anyChip(p, 'alpha-after-super')), JSON.stringify(await held(p)));

  console.log('── a parked chat (the owner\'s case)');
  // Gamma says one thing, then idles off screen with no draft: the hard-pressure sweep parks it.
  await row('w2').click();
  await until(p, async () => (await visibleInput().count()) > 0, 20000);
  await visibleInput().first().click();
  await visibleInput().first().fill('hello');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(2500);
  await row('w0').click();
  let parked = false;
  for (let i = 0; i < 6 && !parked; i++) {
    await p.waitForTimeout(4000);
    await row('w2').click();
    parked = await until(p, async () => (await p.locator('[data-testid="parked-chat"] .chat-cmp-input:visible').count()) > 0, 2500);
    if (!parked) await row('w0').click();
  }
  ok('Gamma is parked: its transcript and composer are drawn, no process', parked);
  const r5 = await dropFiles(p, '[data-testid="parked-chat"] .chat-cmp-input', 'parked-drop');
  ok('a drop on the parked chat\'s composer is taken', r5?.dropTaken === true, JSON.stringify(r5));
  ok('the files attach in the parked chat\'s composer', await until(p, () => holds(p, 'parked-drop')), JSON.stringify(await held(p)));
  await p.waitForTimeout(400);
  await shot('05-parked-chat-drop');
  // The message that wakes it carries them: the sent bubble names both files, the composer is empty.
  await p.locator('[data-testid="parked-chat"] .chat-cmp-input:visible').first().click();
  await p.keyboard.press('End');
  await p.keyboard.type(' look at these');
  await p.keyboard.press('Enter');
  const bubble = async () => p.evaluate(() => [...document.querySelectorAll('.chat-pane')].filter((e) => e.getClientRects().length > 0).map((e) => e.innerText).join(' '));
  ok('the waking message goes out with both files', await until(p, async () => { const t = await bubble(); return /look at these/.test(t) && t.includes('parked-drop.png') && t.includes('parked-drop.txt'); }, 20000), (await bubble()).slice(-400));
  ok('…and the composer no longer holds them', await until(p, async () => !(await anyChip(p, 'parked-drop')), 10000), JSON.stringify(await held(p)));
  await shot('06-parked-chat-sent');

  ok('zero page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  await ctx.close();
} catch (err) {
  ok('run finished', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  await browser.close();
  srv.kill();
  rmSync(SCRATCH, { recursive: true, force: true });
}
console.log(fails.length ? `\n${fails.length} check(s) failed:\n - ${fails.join('\n - ')}` : '\nall checks passed');
process.exit(fails.length ? 1 : 0);
