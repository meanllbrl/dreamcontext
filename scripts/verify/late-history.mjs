#!/usr/bin/env node
/**
 * A chat whose history answer comes LATE (brief bos-sohbet, 2026-12-26): every
 * `/agent/chat-history` answer is held DELAY ms, for the project's Super chat and a member's, at
 * Mac width (1440) and on the signed-in phone (390, Mac mode's loopback stand-in).
 * Each conversation took over three earlier ones by handoffs, all short.
 *
 *   dreamcontext builder heavy -- node scripts/verify/late-history.mjs [outDir]
 *   DC_CLI=<other dist/index.js> (a "before")   DELAY=9000   DC_VERIFY_DESKTOP=1800x1169   ONLY=desktop|phone   MODES=late,quick,error
 *
 * Measures, from the chat's first history request: when the newest answer is on screen, when the
 * whole chain is, and whether the chat says it is loading meanwhile. `error`: the server answers
 * 500 until Retry is pressed: the chat says so and the press brings the history.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, expand, superRow } from './lib/phone-shell.mjs';
import { cleanEnv, freePort, openMember, pageFetch, reporter, stage, startServer, superStandin, toMainStage, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'late-history'));
const [dW, dH] = (process.env.DC_VERIFY_DESKTOP ?? '').split('x').map(Number);
const DELAY = Number(process.env.DELAY || 9000);
const ONLY = process.env.ONLY || '';
const MODES = (process.env.MODES || 'late,quick,error').split(',');
const BEFORE = !!process.env.DC_CLI;
const root = join(realpathSync(tmpdir()), `dc-late-history-${process.pid}`);
const HOME = join(root, 'home');
const VAULT = 'acme';
const PROJ = join(root, VAULT);
const CHAIN = 3;
const LAST = 'Newest answer: the weekly report is ready.';
const FIRST = 'Oldest answer 1.';
const { ok, summary, result } = reporter();
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: cleanEnv(HOME), encoding: 'utf-8', timeout: 120000 });

function setup() {
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(root, 'reports.ndjson'), cli: CLI }));
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', superAgent: true }));
  for (const r of [dc('vaults', 'add', VAULT, PROJ), dc('agents', 'create', 'pam', '--title', 'Pam · Receptionist', '--prompt', 'Greets every new parent.')]) if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  const session = randomUUID();
  writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({ v: 1, session, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] }));
  return session;
}

/** `tip`'s conversation and CHAIN earlier ones it took over, two short exchanges each. */
function seedChain(tip) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const ids = [...Array.from({ length: CHAIN }, () => randomUUID()), tip];
  ids.forEach((id, n) => {
    const at = (i) => new Date(Date.now() - (ids.length - n) * 3600_000 + i * 30_000).toISOString();
    const row = (type, text, i) => JSON.stringify({ type, cwd: PROJ, uuid: randomUUID(), sessionId: id, timestamp: at(i), message: { role: type, content: [{ type: 'text', text }] } });
    const last = n === ids.length - 1;
    writeFileSync(join(dir, `${id}.jsonl`), `${[row('user', `Question in part ${n + 1}?`, 1), row('assistant', n === 0 ? FIRST : `Answer in part ${n + 1}.`, 2), row('user', `Another question in part ${n + 1}?`, 3), row('assistant', last ? LAST : `Second answer in part ${n + 1}.`, 4)].join('\n')}\n`);
    if (n > 0) appendFileSync(join(PROJ, '_dream_context', 'state', '.handoff-log.jsonl'), `${JSON.stringify({ title: 'Super Agent', at: at(0), contextTokens: 1, fromSession: ids[n - 1], toSession: id, actedAt: at(0), consumedAt: at(0) })}\n`);
  });
}

/** Holds or fails every chat-history answer; `first` is when the page first asked for `id`. */
async function hold(ctx, mode, id) {
  const st = { first: 0, asked: 0, mode };
  await ctx.route('**/api/agent/chat-history**', async (r) => {
    if (r.request().url().includes(id)) { st.asked += 1; st.first ||= Date.now(); if (process.env.TRACE) console.log(`  ask +${Date.now() - st.first} ${r.request().url().split('?')[1].replace(/claudeId=[^&]+/, '')} ${JSON.stringify(r.request().headers()['x-dreamcontext-vault'])}`); }
    if (st.mode === 'error') { await r.fulfill({ status: 500, json: { error: 'busy', message: 'busy' } }).catch(() => {}); return; }
    if (st.mode === 'late') await new Promise((f) => setTimeout(f, DELAY));
    await r.continue().catch(() => {});
  });
  return st;
}

/** Marks the chat on top as `data-on-top`: a member's stage lies over main's, which stays laid out. */
const onTop = (p) => p.evaluate(() => {
  for (const e of document.querySelectorAll('.chat-pane')) {
    const b = e.getBoundingClientRect();
    const hit = b.width ? document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) : null;
    e.toggleAttribute('data-on-top', !!hit && e.contains(hit));
  }
}).catch(() => {});
const paneText = async (p) => { await onTop(p); return p.evaluate(() => document.querySelector('.chat-pane[data-on-top]')?.innerText ?? '').catch(() => ''); };
const fromEnd = async (p) => { await onTop(p); return p.evaluate(() => { const e = document.querySelector('.chat-pane[data-on-top] .chat-scroll'); return e ? Math.round(e.scrollHeight - e.scrollTop - e.clientHeight) : -1; }); };
const seen = async (p, text, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if ((await paneText(p)).includes(text)) return Date.now(); await p.waitForTimeout(50); } return 0; };
const secs = (st, at) => (at ? `${((at - st.first) / 1000).toFixed(1)} s` : 'never');

async function measure(p, st, name) {
  const until1 = Date.now() + 30_000;
  while (!st.first && Date.now() < until1) await p.waitForTimeout(20);
  if (!ok(`${name}: the chat asks for its history`, !!st.first, await paneText(p))) { await p.screenshot({ path: join(OUT, `${name}-fail.png`) }); return; }
  if (st.mode === 'late') {
    await p.waitForTimeout(2500);
    const text = await paneText(p);
    await p.screenshot({ path: join(OUT, `${name}-loading.png`) });
    ok(`${name}: says it is loading`, text.includes('Loading the history'), text.slice(0, 300));
  }
  if (st.mode === 'error') {
    const said = await seen(p, 'The history could not be read.', 45_000);
    await p.screenshot({ path: join(OUT, `${name}-failed.png`) });
    ok(`${name}: says the history did not come (${secs(st, said)})`, !!said, (await paneText(p)).slice(0, 300));
    if (!said) return;
    st.mode = 'quick';
    const t = Date.now();
    await p.locator('.chat-pane[data-on-top] [data-history-retry]').click({ timeout: 5000 });
    const back = await seen(p, LAST, 5000);
    ok(`${name}: Retry brings it (${back ? back - t : '-'} ms)`, !!back);
    return;
  }
  const newest = await seen(p, LAST, 70_000);
  if (st.mode === 'late') await p.screenshot({ path: join(OUT, `${name}-opened.png`) });
  // TRACE=1: every change of the list's scroll, to see what moved it.
  if (process.env.TRACE) await p.evaluate(() => { window.__tr = []; let was = ''; const tick = () => { const e = document.querySelector('.chat-pane[data-on-top] .chat-scroll'); if (e) { const now = JSON.stringify([e.scrollTop, e.scrollHeight, e.clientHeight, e.querySelectorAll('[data-item-id]').length, getComputedStyle(e).paddingBottom, e.lastElementChild?.getBoundingClientRect().height, document.querySelector('.chat-pane[data-on-top] [data-history-older]')?.textContent, !!document.querySelector('.chat-pane[data-on-top] .chat-jump')]); if (now !== was) { was = now; window.__tr.push(`${Math.round(performance.now())} ${now}`); } } requestAnimationFrame(tick); }; tick(); });
  const all = await seen(p, FIRST, 70_000);
  console.log(`  » ${name}: newest answer ${secs(st, newest)}, whole chain ${secs(st, all)}, asked ${st.asked}`);
  ok(`${name}: no second wait on top`, !!newest && newest - st.first < (st.mode === 'late' ? DELAY + 1500 : 3000), secs(st, newest));
  ok(`${name}: every earlier part comes too, once`, !!all && (await paneText(p)).split(FIRST).length === 2);
  const end = await until(p, async () => { const d = await fromEnd(p); return d >= 0 && d < 40; }, 4000);
  await p.screenshot({ path: join(OUT, `${name}-whole.png`) });
  if (process.env.TRACE) console.log((await p.evaluate(() => window.__tr)).join('\n'));
  ok(`${name}: it stands at its end`, end, `${await fromEnd(p)} px from it`);
}

let srv = null; let browser = null;
try {
  const main = setup();
  seedChain(main);
  const port = await freePort();
  srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(root, 'server.log'), extraEnv: { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(root, 'power.log') } });
  const base = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  const desk = async () => { const c = await browser.newContext({ viewport: { width: dW || 1440, height: dH || 900 }, deviceScaleFactor: 2, colorScheme: 'dark' }); await markAnnouncementsSeen(c, base); return c; };
  // The member is on, and its conversation's id is the server's.
  const c0 = await desk(); const p0 = await c0.newPage();
  await p0.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' }); await p0.waitForTimeout(1500);
  const on = await pageFetch(p0, VAULT, 'POST', '/agents/pam/enabled', { enabled: true });
  const opened = await pageFetch(p0, VAULT, 'POST', '/super/member', { slug: 'pam' });
  const member = opened.json?.session ?? opened.json?.state?.session;
  if (!member) throw new Error(`member open: ${JSON.stringify([on, opened]).slice(0, 600)}`);
  seedChain(member);
  await c0.close();
  // A cold transcript folder is taken in by the server's index within one sweep.
  for (const id of [main, member]) for (let i = 0; i < 80; i++) {
    const r = await (await fetch(`${base}/api/agent/chat-history?claudeId=${id}`, { headers: { 'X-Dreamcontext-Vault': VAULT } })).json();
    if (r.items?.length >= 4 && r.older) break;
    if (i === 79) throw new Error(`history never read: ${JSON.stringify(r).slice(0, 300)}`);
    await new Promise((f) => setTimeout(f, 1000));
  }
  const post = async (path, body = {}) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  await post('/api/handsfree/mac/setup'); await post('/api/handsfree/mac/start', { vaults: [VAULT] });

  const onMac = async (who, mode) => {
    const c = await desk(); const st = await hold(c, mode, who === 'super' ? main : member); const p = await c.newPage();
    const crashes = []; p.on('pageerror', (e) => crashes.push(String(e).slice(0, 200)));
    await p.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    if (who === 'super') await toMainStage(p); else { await p.waitForTimeout(2500); await openMember(p, 'pam'); await stage(p, 'm:pam').waitFor({ timeout: 15000 }); }
    await measure(p, st, `mac-${who}-${mode}`);
    ok(`mac-${who}-${mode}: no crash`, !crashes.length, crashes.join(' | '));
    await c.close();
  };
  const onPhone = async (who, mode) => {
    const c = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    await markAnnouncementsSeen(c, base);
    const st = await hold(c, mode, who === 'super' ? main : member); const p = await c.newPage();
    const { url } = await post('/api/handsfree/mac/qr');
    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await until(p, () => drawerShown(p), 20000);
    await expand(p, VAULT);
    const row = who === 'super' ? superRow(p, VAULT) : p.locator(`[data-testid="pg-row-member:${VAULT}:pam"] .pg-chat-row`);
    await until(p, async () => (await row.count()) > 0, 20000);
    await row.first().click();
    await measure(p, st, `phone-${who}-${mode}`);
    await c.close();
  };
  // Two at a time, never the same chat on both: one chat on two screens would share its socket.
  for (const mode of MODES) for (const [mac, phone] of [['super', 'member'], ['member', 'super']]) {
    await Promise.all([ONLY !== 'phone' && onMac(mac, mode), ONLY !== 'desktop' && onPhone(phone, mode)]);
  }
} catch (e) {
  ok('ran to the end', false, e?.stack ?? e);
  try { console.log(readFileSync(join(root, 'server.log'), 'utf-8').slice(-1500)); } catch { /* none */ }
} finally {
  await browser?.close().catch(() => {});
  srv?.kill();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ }
}
console.log(`\n${BEFORE ? 'other build' : 'this build'} · screenshots: ${OUT}\n${summary()}`);
process.exit(result.fails.length ? 1 : 0);
