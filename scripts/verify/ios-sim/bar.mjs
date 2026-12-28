#!/usr/bin/env node
/**
 * The phone bar, measured in the booted iOS Simulator's Safari over a real Cloudflare tunnel
 * (telefon-premium-cita R4, D7). A phone job is done only when this passes in the Simulator;
 * what a Simulator cannot show (haptic ticks, web push, the Home Screen widget) is listed as
 * "owner device" and never claimed.
 *
 *   node scripts/verify/ios-sim/bar.mjs [--cli <dist/index.js>] [--label <name>] [--out <dir>]
 *        [--flows 1,2,3,5,6,7,8,11,14,15,16,17] [--loopback] [--serve] [--away <ms>]
 *
 * --cli      the build to measure (default: the globally installed dreamcontext, i.e. the cut on
 *            this Mac; `dist/index.js` after `npm run build` for a branch)
 * --loopback skip the tunnel: the Simulator talks to the proxy on 127.0.0.1 (faster, not the real path)
 * --serve    set everything up, print the address and the eval endpoint, and stay up (manual work:
 *            `scripts/verify/ios-sim/ev.sh 'return innerHeight'`)
 * Simulator: $SIM_UDID, or the booted device named $SIM_NAME (default "iPhone 17").
 *
 * Scratch HOME, invented projects `orchard` (a 300-turn chat over three days, Threads posts) and
 * `lighthouse`; `claude` is a stand-in that streams a long Turkish answer (fake-claude.mjs).
 * Writes <out>/bar.json, one recording per flow (<out>/f<N>.mp4) and screenshots (<out>/f<N>.png).
 * Exit 0 when every measured flow met its target.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { cleanEnv, freePort, startServer } from '../lib/super-scratch.mjs';
import { ensureCompanion, openUrl, pickDevice, press, quitSafari, record, screenshot, serverTunnel, sleep, startBridgeProxy, openOwnTunnel, swipe, tap, until } from './sim.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const flag = (f) => process.argv.includes(f);
const installed = () => { try { return realpathSync(execFileSync('which', ['dreamcontext'], { encoding: 'utf-8' }).trim()); } catch { return null; } };
const CLI = resolve(arg('--cli', installed() ?? join(REPO, 'dist', 'index.js')));
const LABEL = arg('--label', 'run');
const OUT = resolve(arg('--out', join(REPO, 'tmp', 'verify', 'ios-sim', LABEL)));
const FLOWS = arg('--flows', '1,2,3,5,6,7,8,11,12,13').split(',').map(Number);
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-ios-sim-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ORCHARD = join(SCRATCH, 'orchard');
const LIGHTHOUSE = join(SCRATCH, 'lighthouse');
const LONG_END = 'LONG-CHAT-LAST-LINE';
const projDir = (d) => join(HOME, '.claude', 'projects', d.replace(/[^a-zA-Z0-9]/g, '-'));

// ── scratch ───────────────────────────────────────────────────────────────────────────────────
function cli(args, cwd) { return spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(HOME), encoding: 'utf-8' }); }

/** The kind of chat the owner keeps open: 300 turns over three days, paragraphs and tool calls. */
function longTranscript(cwd, sid) {
  const rows = [];
  const t0 = Date.now() - 3 * 24 * 3600_000;
  const push = (o, i) => rows.push(JSON.stringify({ ...o, cwd, uuid: randomUUID(), timestamp: new Date(t0 + i * 14 * 60_000).toISOString(), sessionId: sid }));
  const para = 'The phone opens the chat, reads the transcript and draws every line it has. '.repeat(4);
  for (let i = 0; i < 300; i++) {
    push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Turn ${i}: check the build and tell me what broke.` }] } }, i);
    const id = `toolu_${i}`;
    const content = i % 3 === 0
      ? [{ type: 'text', text: `${para}\n\n${para}` }, { type: 'tool_use', id, name: 'Bash', input: { command: `npm test -- --grep case-${i}`, description: 'Run the tests' } }]
      : [{ type: 'text', text: `${para}\n\nSecond paragraph of turn ${i}.${i === 299 ? ` ${LONG_END}` : ''}` }];
    push({ type: 'assistant', message: { role: 'assistant', content } }, i);
    if (i % 3 === 0) push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `ok ${i}` }] } }, i);
  }
  mkdirSync(projDir(cwd), { recursive: true });
  writeFileSync(join(projDir(cwd), `${sid}.jsonl`), `${rows.join('\n')}\n`);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), ORCHARD, LIGHTHOUSE, OUT]) mkdirSync(d, { recursive: true });
  for (const d of [ORCHARD, LIGHTHOUSE]) { spawnSync('git', ['init', '-q'], { cwd: d }); mkdirSync(projDir(d), { recursive: true }); }
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, `#!${process.execPath}\n${readFileSync(join(HERE, 'fake-claude.mjs'), 'utf-8').replace(/^#!.*\n/, '')}`);
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true, chatPermissionMode: 'auto', superAgent: true }));
  for (const [name, path] of [['orchard', ORCHARD], ['lighthouse', LIGHTHOUSE]]) {
    cli(['init', '-y', '--name', name, '--description', 'A scratch project for the phone bar'], path);
    const r = cli(['vaults', 'add', name, path], path);
    if (r.status !== 0) throw new Error(`vaults add ${name}: ${r.stderr || r.stdout}`);
  }
  try { execFileSync('npx', ['--yes', 'tsx', join(REPO, 'scripts', 'verify', 'threads-faz1-seed.ts'), 'posts', ORCHARD, LIGHTHOUSE], { env: cleanEnv(HOME), cwd: REPO, encoding: 'utf-8', stdio: 'pipe' }); } catch (e) { console.log(`  (threads seed skipped: ${String(e.message).split('\n')[0]})`); }
}

async function mac(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

// ── page helpers (sent once per page; every measurement is real iOS WebKit) ──────────────────
const H = String.raw`
if (!window.__h) {
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
  const q = (s) => [...document.querySelectorAll(s)].find(vis) || null;
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; };
  const scroller = () => [...document.querySelectorAll('.chat-scroll')].find((x) => x.clientHeight > 0) || null;
  const vv = () => ({ h: Math.round(visualViewport.height), top: Math.round(visualViewport.offsetTop), inner: innerHeight });
  const kbOpen = () => visualViewport.height < innerHeight - 120;
  const textField = () => { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.isContentEditable); };
  // A trace that starts on the next touch event 'on' (touchend for a tap: what the page acts on;
  // touchstart for a press or a drag), samples every frame for ms, and keeps the frames.
  const trace = (ms, sample, on = 'touchstart') => new Promise((done) => {
    const out = { t0: null, frames: [] };
    const begin = () => { if (out.t0 === null) out.t0 = performance.now(); };
    addEventListener(on, begin, { capture: true, passive: true, once: true });
    const hardEnd = performance.now() + ms + 15000;
    const loop = () => {
      const now = performance.now();
      if (out.t0 !== null) out.frames.push([Math.round(now - out.t0), ...sample()]);
      if ((out.t0 !== null && now - out.t0 > ms) || now > hardEnd) { done(out); return; }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.__traceOut = out;
  });
  window.__h = { vis, q, box, scroller, vv, kbOpen, textField, trace };
}
`;

let EV = null;
const ev = (code, ms) => EV.eval(`${H}\n${code}`, ms);
let UDID = null;
let OFF = 0; // page y + OFF = screen point y

/** The page's top inside the screen, from a real tap on a full-screen probe the page adds. */
async function calibrate() {
  await ev(`const d=document.createElement('div');d.id='__cal';d.style.cssText='position:fixed;inset:0;z-index:2147483647;background:transparent';d.addEventListener('touchstart',(e)=>{window.__calY=e.touches[0].clientY;window.__calX=e.touches[0].clientX;},{passive:true});document.body.appendChild(d);window.__calY=null;return 1;`);
  tap(UDID, 200, 300);
  const y = await until(() => ev('return window.__calY'), 4000);
  await ev(`document.getElementById('__cal')?.remove(); return 1;`);
  if (y === null) throw new Error('calibrate: the probe saw no touch');
  OFF = 300 - y;
}

const tapEl = async (sel) => {
  const b = await ev(`return __h.box(__h.q(${JSON.stringify(sel)}))`);
  if (!b) throw new Error(`not on screen: ${sel}`);
  tap(UDID, b.x, b.y + OFF);
  return b;
};

// ── the bar ──────────────────────────────────────────────────────────────────────────────────
const results = [];
const RAW = {}; // raw per-frame traces, kept in bar.json for a second look
const row = (flow, name, value, target, ok, note = '') => {
  results.push({ flow, name, value, target, ok, note });
  const mark = ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL';
  console.log(`  ${String(flow).padStart(2)} ${mark.padEnd(4)} ${name.padEnd(38)} ${String(value).padEnd(14)} target ${target}${note ? `  (${note})` : ''}`);
};
const ms = (v) => (v === null || v === undefined ? 'never' : `${v} ms`);

/** Type into the focused composer the way a keystroke does (React's value setter + an input
 *  event), so the on-screen keyboard stays up. */
async function typeInPage(text) {
  await ev(`const ta=document.activeElement && document.activeElement.tagName==='TEXTAREA' ? document.activeElement : __h.q('.chat-cmp-input'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(ta, ta.value + ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input',{bubbles:true})); return ta.value`);
}

/** The on-screen keys are up (a keyboard that shows only iOS's form bar does not count). */
async function keysUp() { return ev('return visualViewport.height < innerHeight - 120'); }

async function rec(n, fn) {
  const r = await record(UDID, join(OUT, `f${n}.mp4`));
  try { await fn(); } finally { await sleep(400); screenshot(UDID, join(OUT, `f${n}.png`)); await r.stop(); }
}

async function waitPage(ms = 30000) { return until(() => ev('return location.pathname', 2500), ms, 300); }

/** The boot slices of the open on screen (C6 marks + resource timing): SW start, ttfb, the boot
 *  JS loaded, eval (boot JS loaded -> `dc:boot`), the dispatch hop, hydrate, render, shell. */
const SPLIT = String.raw`
const mk=(n)=>{const e=performance.getEntriesByName(n,'mark')[0];return e?Math.round(e.startTime):null};
const d=mk('dc:dispatch'), b=mk('dc:boot'), w=mk('dc:draw'), k=mk('dc:kept'), r=mk('dc:render');
const n=performance.getEntriesByType('navigation')[0];
const res=performance.getEntriesByType('resource');
const before=(t)=>res.filter(x=>/\/assets\/[^?]*\.js(\?|$)/.test(x.name)&&t!==null&&x.startTime<t);
const js=before(b);
const jsEnd=js.length?Math.round(Math.max(...js.map(x=>x.responseEnd))):null;
const css=res.filter(x=>/\/assets\/[^?]*\.css(\?|$)/.test(x.name)&&b!==null&&x.startTime<b);
return { sw: n&&n.workerStart?Math.round(n.workerStart):null, ttfb: n?Math.round(n.responseStart):null, html: n?Math.round(n.responseEnd):null,
  jsEnd, dispatch:d, boot:b, draw:w, kept:k, render:r, eval: (b!==null&&jsEnd!==null)?Math.max(0,b-jsEnd):null, hop:(d!==null&&b!==null)?b-d:null,
  jsN: js.length, jsKB: Math.round(js.reduce((a,x)=>a+(x.decodedBodySize||0),0)/1024), cssKB: Math.round(css.reduce((a,x)=>a+(x.decodedBodySize||0),0)/1024),
  longTasks: window.__simMarks.longTasks || null };`;

const median = (xs) => { const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };

async function flow1(origin) {
  // Each rep: Safari quit, the icon tapped again, twice (both open from the kept shell). C6: the
  // two re-opens run REPS times and the bar reports medians, with the boot split per open.
  const reps = Math.max(1, Number(arg('--reps', '3')));
  const splits = { 're-open (Safari quit)': [], '2nd re-open (kept shell)': [] };
  RAW.flow1 = [];
  for (let rep = 1; rep <= reps; rep++) {
    for (const tag of Object.keys(splits)) {
      let tOpen = 0;
      await rec(1, async () => {
        quitSafari(UDID); await sleep(1200);
        tOpen = Date.now();
        openUrl(UDID, `${origin}/`);
        await waitPage(40000);
        await until(() => ev('return window.__simMarks.list !== null'), 15000, 250);
        await sleep(2500);
      });
      const m = await ev('return window.__simMarks');
      const sp = await ev(SPLIT);
      const nav = await ev(`const n=performance.getEntriesByType('navigation')[0]; const p=performance.getEntriesByType('paint').find(x=>x.name==='first-contentful-paint'); return { dcl: n? Math.round(n.domContentLoadedEventEnd):null, fcp: p? Math.round(p.startTime):null, kb: Math.round(performance.getEntriesByType('resource').reduce((a,r)=>a+(r.transferSize||0),0)/1024), req: performance.getEntriesByType('resource').length }`);
      const hit = EV.hitsSince(tOpen).filter((h) => h.at <= tOpen + 6000);
      const assets = hit.filter((h) => h.path.startsWith('/assets/') && h.status === 200);
      const one = { rep, tag, shell: m.shell, list: m.list, ...sp, macAssets: assets.length };
      splits[tag].push(one);
      RAW.flow1.push(one);
      const r = (name, v, target, ok, note) => row(1, `${tag} #${rep}: ${name}`, v, target, ok, note);
      r('shell', ms(m.shell), '<= 400 ms (median)', null, `sw ${sp.sw}, ttfb ${sp.ttfb}, js loaded ${sp.jsEnd} (${sp.jsN} files, ${sp.jsKB} KB), dispatch ${sp.dispatch}, boot ${sp.boot} (eval ${sp.eval}, hop ${sp.hop}), draw ${sp.draw}, kept ${sp.kept}, render ${sp.render}; dcl ${nav.dcl}, fcp ${nav.fcp}, ${nav.req} req`);
      r('files fetched from the Mac', `${assets.length} assets`, '0 (kept on the phone)', assets.length === 0, `${hit.length} requests reached the Mac, ${Math.round(hit.reduce((a, h) => a + h.bytes, 0) / 1024)} KB of them; assets ${Math.round(assets.reduce((a, h) => a + h.bytes, 0) / 1024)} KB${assets.length ? `: ${assets.map((h) => h.path.split('/').pop()).join(', ')}` : ''}`);
      r('chat list', ms(m.list), '<= 1000 ms', m.list !== null && m.list <= 1000);
      const fe = m.emptyList.filter((t) => m.list === null || t < m.list);
      r('false "No chats yet"', fe.length ? `${fe[0]}-${fe[fe.length - 1]} ms` : 'none', 'none', fe.length === 0);
      if (sp.longTasks) r('long tasks in the first 2 s after render', `${sp.longTasks.filter((t) => sp.render !== null && t[0] >= sp.render && t[0] <= sp.render + 2000).length}`, 'info', null, JSON.stringify(sp.longTasks.slice(0, 8)));
    }
  }
  // Medians per re-open kind, and the premise projection (plan: a boot closure of 2.0 MB from 5.9).
  const RATIO = Number(arg('--ratio', String(2.0 / 5.9)));
  for (const [tag, xs] of Object.entries(splits)) {
    const med = (k) => median(xs.map((x) => x[k]));
    const shell = med('shell');
    row(1, `cold open ${tag}: shell (median of ${xs.length})`, ms(shell), '<= 400 ms', shell !== null && shell <= 400, `list median ${ms(med('list'))}`);
    row(1, `cold open ${tag}: chat list (median)`, ms(med('list')), '<= 1000 ms', med('list') !== null && med('list') <= 1000);
    // hydrate = what the first render waited for after the entry ran (`dc:draw`; a build before
    // the mark: `dc:kept`, when the render waited on the kept store); render = draw -> commit.
    const drawAt = (x) => (x.draw !== null && x.draw !== undefined ? x.draw : x.kept);
    const slices = xs.map((x) => ({ pre: x.boot !== null && x.eval !== null ? x.boot - x.eval : null, eval: x.eval, hydrate: drawAt(x) !== null && x.boot !== null ? drawAt(x) - x.boot : null, render: x.render !== null && drawAt(x) !== null ? x.render - drawAt(x) : null, paint: x.shell !== null && x.render !== null ? x.shell - x.render : null }));
    const sm = (k) => median(slices.map((s) => s[k]));
    const proj = [sm('pre'), sm('eval'), sm('hydrate'), sm('render'), sm('paint')].every((v) => v !== null)
      ? Math.round(sm('pre') + sm('eval') * RATIO + sm('hydrate') + sm('render') + sm('paint')) : null;
    row(1, `${tag}: split (medians)`, `pre ${sm('pre')} / eval ${sm('eval')} / hydrate ${sm('hydrate')} / render ${sm('render')} / to shell ${sm('paint')} ms`, 'info', null, `sw ${med('sw')}, ttfb ${med('ttfb')}, js loaded ${med('jsEnd')}, hop ${med('hop')}, boot JS ${med('jsKB')} KB, CSS ${med('cssKB')} KB`);
    row(1, `${tag}: projection at ${(RATIO * 100).toFixed(0)}% eval`, ms(proj), '<= 400 ms (premise)', null, 'pre + eval x ratio + hydrate + render + to shell');
  }
}

/**
 * Flow 12 (W5, the kept app shell; Super's conditions 12 Dec): a new build reaches the phone on
 * the next open, the installed app's /login launch opens the app, and an unreachable Mac still
 * shows the offline page fast. Runs last: it edits the served index.html (restored after).
 */
async function flow12(origin) {
  const idx = join(dirname(CLI), 'dashboard', 'index.html');
  const original = readFileSync(idx, 'utf8');
  const probe = '<meta name="dc-build-probe" content="w5" />';
  const hasProbe = () => ev('return !!document.querySelector(\'meta[name="dc-build-probe"]\')', 5000);
  const reopen = async (path) => {
    quitSafari(UDID); await sleep(1200);
    const t = Date.now();
    openUrl(UDID, `${origin}${path}`);
    await waitPage(30000);
    await until(() => ev('return window.__simMarks && window.__simMarks.shell !== null'), 15000, 200);
    const m = await ev('return window.__simMarks');
    return { t, shell: m ? m.shell : null, path: await ev('return location.pathname + location.search') };
  };
  // Never leave the probe in a build (the default --cli is the installed one): an interrupted run
  // restores the page before it exits.
  const restore = () => { try { writeFileSync(idx, original); } catch {} };
  const onSignal = () => { restore(); process.exit(130); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    writeFileSync(idx, original.replace(/<head[^>]*>/i, (h) => h + probe));
    const a = await reopen('/');
    const aNew = await hasProbe();
    await sleep(3000); // the check behind the open keeps the new page
    const b = await reopen('/');
    const bNew = await hasProbe();
    row(12, 'new build: the open right after it', aNew ? 'new build' : 'kept build', 'kept build (instant), checked behind', null, `shell ${ms(a.shell)}`);
    row(12, 'new build: the next open', bNew ? 'new build' : 'old build', 'new build', bNew, `shell ${ms(b.shell)}`);
  } finally {
    restore();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  await sleep(3000);
  const l = await reopen('/login');
  const inApp = await ev('return !!document.querySelector(\'[data-testid="pg-home"], [data-testid="pg-list"]\')', 5000).catch(() => false);
  row(12, 'launch URL /login (signed in): opens the app', inApp ? `app at ${l.path}` : `not the app (${l.path})`, 'the app, signed in', inApp && l.path.startsWith('/?vault='), `shell ${ms(l.shell)}`);
  // The Mac unreachable: the app opens from the kept shell, then the offline page takes over.
  EV.setDown(true);
  try {
    await rec(12, async () => {
      quitSafari(UDID); await sleep(1200);
      openUrl(UDID, `${origin}/`);
      const t0 = Date.now();
      for (const at of [500, 1000, 1500, 2000, 3000, 4000, 6000]) {
        await sleep(Math.max(0, t0 + at - Date.now()));
        screenshot(UDID, join(OUT, `f12-down-${at}.png`));
      }
    });
    const live = await ev('return location.pathname', 2500).then(() => true, () => false);
    row(12, 'Mac unreachable: offline page shown', live ? 'app still (bridge answers)' : 'offline page (no app bridge)', 'offline page', !live, 'f12-down-<ms>.png show when; read them');
  } finally {
    EV.setDown(false);
  }
  // Back up: the offline page reloads itself into the app.
  const back = await until(() => ev('return !!document.querySelector(\'[data-testid="pg-home"], [data-testid="pg-list"]\')', 2500).catch(() => false), 40000, 1000);
  row(12, 'Mac back: the offline page returns to the app', back ? 'app' : 'still offline', 'app', !!back);
}

async function openLongChat() {
  const sel = '[data-testid="pg-list"] .pg-chat-row';
  await until(() => ev(`return !!__h.q(${JSON.stringify(sel)})`), 15000);
  const b = await ev(`const r=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(__h.vis); const hit=r.find(x=>/Turn|check the build/.test(x.textContent))||r[0]; return __h.box(hit)`);
  const tr = ev(String.raw`return __h.trace(10000, () => { const s=__h.scroller(); const txt = s ? s.textContent : ''; return [ !!document.querySelector('[data-testid="pg-nav-header"]') ? 1 : 0, s && s.querySelector('.markdown-body, .chat-msg-user-bubble') ? 1 : 0, txt.includes(${JSON.stringify(LONG_END)}) ? 1 : 0, /Say something to start/.test(txt) ? 1 : 0, __h.textField() ? 1 : 0, __h.kbOpen() ? 1 : 0, __h.q('[data-testid="pg-opening"]') ? 1 : 0, __h.q('[data-testid="agent-arriving"]') ? 1 : 0, __h.q('.chat-banner-reconnecting') ? 1 : 0 ]; }, 'touchend')`, 30000);
  await sleep(300);
  tap(UDID, b.x, b.y + OFF);
  return tr;
}

async function flow2() {
  let t;
  await rec(2, async () => { t = await openLongChat(); });
  // Later flows need the history on screen (the flow-2 numbers are already taken): wait, and when
  // the chat stays drawn empty, go back and open it again (at most three times).
  const hasHistory = () => ev(`const s=__h.scroller(); return !!s && s.textContent.includes(${JSON.stringify(LONG_END)})`);
  let reopened = 0;
  while (!(await until(hasHistory, 8000, 300)) && reopened < 3) {
    reopened++;
    await ev(`const b=document.querySelector('[data-testid="pg-nav-back"]'); if (b) b.click(); return 1;`);
    await sleep(1500);
    await openLongChat();
  }
  if (reopened) row(2, 'open chat: reopened until history showed', `${reopened}x`, 'info', null, (await hasHistory()) ? 'history shown' : 'still empty: later flows run on an empty chat');
  const first = (i) => { const f = t.frames.find((x) => x[i] === 1); return f ? f[0] : null; };
  row(2, 'open chat: history visible', ms(first(2)), '<= 100 ms', first(2) !== null && first(2) <= 100);
  row(2, 'open chat: last line on screen', ms(first(3)), '<= 300 ms', first(3) !== null && first(3) <= 300, 'tap (touchend) to the last line being in the list; trace 10 s');
  const empty = t.frames.filter((x) => x[4] === 1);
  row(2, 'open chat: "Say something to start" drawn', empty.length ? `${empty.length} frames` : 'none', 'none', empty.length === 0);
  const emptyMs = empty.length ? `${empty[0][0]}-${empty[empty.length - 1][0]} ms` : '';
  if (emptyMs) results[results.length - 1].note = `drawn ${emptyMs} after the tap`;
  const kb = t.frames.some((x) => x[5] === 1 || x[6] === 1);
  row(2, 'open chat: keyboard stays closed', kb ? 'opened' : 'closed', 'closed', !kb);
  RAW.f2 = t.frames;
  standIns(2, 'open chat', t.frames);
}

/** The stand-ins a tap can show before the chat itself (sohbet-anlik-acilis): the opening
 *  skeleton (PhoneChatOpening), the page's "Opening" hold, the reconnect chip. Columns 7-9 of an
 *  openLongChat trace. A chat the phone already holds shows none of them. */
function standIns(flow, what, frames) {
  for (const [i, name] of [[7, 'skeleton'], [8, '"Opening" hold'], [9, 'reconnect chip']]) {
    const on = frames.filter((x) => x[i] === 1);
    row(flow, `${what}: ${name} drawn`, on.length ? `${on.length} frames, ${on[0][0]}-${on[on.length - 1][0]} ms` : 'none', 'none', on.length === 0);
  }
}

/** Flow 14: the chat opened before (back to the list, then its row again): it is on the phone
 *  already, so it is drawn whole at once, with no stand-in (sohbet-anlik-acilis). */
async function flow14() {
  const back = () => ev(`const b=document.querySelector('[data-testid="pg-nav-back"]'); if (b) b.click(); return !!b;`);
  const times = [];
  for (let rep = 1; rep <= 3; rep++) {
    await back();
    await until(() => ev(`return !!__h.q('[data-testid="pg-list"] .pg-chat-row')`), 8000);
    await sleep(1500);
    let t;
    await rec(14, async () => { t = await openLongChat(); });
    const first = (i) => { const f = t.frames.find((x) => x[i] === 1); return f ? f[0] : null; };
    times.push(first(3));
    row(14, `re-open #${rep}: last line on screen`, ms(first(3)), '<= 100 ms', first(3) !== null && first(3) <= 100);
    standIns(14, `re-open #${rep}`, t.frames);
    RAW[`f14_${rep}`] = t.frames;
  }
  row(14, 're-open: last line on screen (median)', ms(median(times)), '<= 100 ms', median(times) !== null && median(times) <= 100);
}

/** Flow 15: away and back (another app for 25 s, then Safari again), as a phone in the pocket:
 *  no reload, no skeleton, no lost or redrawn history, no flash, the socket back by itself, and
 *  a line typed right after the return goes out. */
async function flow15() {
  const away = Number(arg('--away', '25000'));
  await ev(String.raw`window.__bg = { frames: [], t0: performance.now() }; const s0=__h.scroller(); window.__bgS = s0; const loop = () => { if (!window.__bg) return; const s=__h.scroller(); const txt = s ? s.textContent : ''; window.__bg.frames.push([Math.round(performance.now() - window.__bg.t0), txt.includes(${JSON.stringify(LONG_END)}) ? 1 : 0, __h.q('[data-testid="pg-opening"]') ? 1 : 0, __h.q('[data-testid="agent-arriving"]') ? 1 : 0, __h.q('.chat-banner-reconnecting') ? 1 : 0, s === window.__bgS ? 1 : 0, s ? Math.round(s.scrollHeight - s.clientHeight - s.scrollTop) : -1, /Say something to start/.test(txt) ? 1 : 0, document.visibilityState === 'visible' ? 1 : 0]); requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1;`);
  let back = 0;
  await rec(15, async () => {
    spawnSync('xcrun', ['simctl', 'launch', UDID, 'com.apple.Preferences']);
    await sleep(away);
    back = Date.now();
    spawnSync('xcrun', ['simctl', 'launch', UDID, 'com.apple.mobilesafari']);
    await sleep(6000);
  });
  const same = await ev('return !!window.__bg', 8000).catch(() => false);
  row(15, 'back from the pocket: page kept (no reload)', same ? 'kept' : 'reloaded', 'kept', !!same);
  if (!same) return;
  const all = await ev(String.raw`const f = window.__bg.frames; window.__bg = null; return f;`);
  RAW.f15 = all;
  // Frames after the return: the first visible frame after the longest gap.
  let gapAt = 0; let gap = 0;
  for (let k = 1; k < all.length; k++) if (all[k][0] - all[k - 1][0] > gap) { gap = all[k][0] - all[k - 1][0]; gapAt = k; }
  const after = all.slice(gapAt);
  const t0 = after.length ? after[0][0] : 0;
  const rel = (x) => x[0] - t0;
  const span = (i, v = 1) => { const on = after.filter((x) => x[i] === v); return on.length ? `${on.length} frames, ${rel(on[0])}-${rel(on[on.length - 1])} ms` : 'none'; };
  row(15, 'back: away (rAF gap)', `${gap} ms`, 'info', null, `${after.length} frames sampled after it`);
  row(15, 'back: history missing', span(1, 0), 'none', after.every((x) => x[1] === 1));
  row(15, 'back: skeleton', span(2), 'none', after.every((x) => x[2] === 0));
  row(15, 'back: "Opening" hold', span(3), 'none', after.every((x) => x[3] === 0));
  row(15, 'back: reconnect chip', span(4), 'none', after.every((x) => x[4] === 0));
  row(15, 'back: list redrawn (new scroller)', span(5, 0), 'none', after.every((x) => x[5] === 1));
  row(15, 'back: "Say something to start"', span(7), 'none', after.every((x) => x[7] === 0));
  const moved = after.filter((x, k) => k > 0 && x[6] >= 0 && after[k - 1][6] >= 0 && Math.abs(x[6] - after[k - 1][6]) > 4);
  row(15, 'back: list moved by itself', moved.length ? `${moved.length} frames` : 'none', 'none', moved.length === 0);
  // The socket came back on its own: a line sent right after the return reaches the stand-in.
  const n0 = await ev(`return document.querySelectorAll('.chat-msg-user-bubble').length`);
  await tapEl('.chat-cmp-input');
  await sleep(400);
  await typeInPage('Back from the pocket');
  await ev(`const b=__h.q('.chat-cmp-send'); if (b) b.click(); return 1;`);
  const t1 = Date.now();
  // Answered = a row after his new bubble carries text (the stand-in's streamed answer).
  const answered = await until(() => ev(String.raw`const s=__h.scroller(); const bs=[...document.querySelectorAll('.chat-msg-user-bubble')]; if (!s || bs.length <= ${n0}) return false; const nb=bs[bs.length-1]; const rows=[...s.querySelectorAll('[data-item-id]')]; const own=rows.findIndex((r) => r.contains(nb)); return own >= 0 && rows.slice(own+1).some((r) => r.textContent.trim().length > 3);`), 20000, 150);
  row(15, 'back: a line sent after it is answered', answered ? `${Date.now() - t1} ms` : 'no answer', '<= 3000 ms', !!answered && Date.now() - t1 <= 3000);
}

/** Flow 3 + 5: send a line, then watch the streamed answer follow; a drag up stops following. */
async function flow3and5() {
  let send;
  await rec(3, async () => {
    await tapEl('.chat-cmp-input');
    if (!(await until(keysUp, 4000))) row(3, 'keyboard: keys on screen before send', 'no keys', 'shown', false, 'the keyboard rows of this flow measure nothing');
    await sleep(500);
    // Typed from inside the page, never with `idb ui text`: idb types through a hardware keyboard,
    // and iOS then hides its on-screen keys for the rest of the boot (W4 found every earlier bar
    // run measured the keyboard rows with no keys on screen: visual viewport 712 of 712).
    await typeInPage('Hello from the bar');
    await sleep(500);
    const sb = await ev(`return __h.box(__h.q('.chat-cmp-send'))`);
    // One trace from the send's touchend: the send itself (flow 3), then the streamed answer
    // (flow 5: the stand-in answers ~0.9 s later for ~5 s), then a drag up at 4.5 s.
    send = ev(String.raw`const s=__h.scroller(); const n0=document.querySelectorAll('.chat-msg-user-bubble').length; let last=s.scrollTop; window.__dragAt=null; addEventListener('touchstart', () => { window.__dragAt = performance.now(); }, { capture:true, passive:true }); return __h.trace(8000, () => { const ta=__h.q('.chat-cmp-input'); const bs=[...document.querySelectorAll('.chat-msg-user-bubble')]; const nb=bs[bs.length-1]; const card=__h.q('.chat-cmp-card'); const st=s.scrollTop; const d=Math.round(st-last); last=st; return [ ta && ta.value === '' ? 1 : 0, bs.length > n0 ? 1 : 0, nb ? Math.round(nb.getBoundingClientRect().top) : -1, Math.round(visualViewport.height), card ? Math.round(card.getBoundingClientRect().bottom) : -1, d, Math.round(s.scrollHeight - s.clientHeight - st), window.__dragAt!==null && window.__traceOut && window.__traceOut.t0!==null && window.__dragAt - window.__traceOut.t0 > 1000 ? 1 : 0, __h.q('[data-testid="chat-jump"]') ? 1 : 0, s.scrollHeight, (() => { const rows=[...s.querySelectorAll('[data-item-id]')]; const own=nb ? rows.findIndex((r) => r.contains(nb)) : -1; const ans=own >= 0 ? rows[own+1] : null; return ans ? Math.round(ans.getBoundingClientRect().top - s.getBoundingClientRect().top) : 99999; })() ]; }, 'touchend')`, 30000);
    const mid = await ev(`return __h.box(__h.scroller())`);
    await sleep(300);
    tap(UDID, sb.x, sb.y + OFF);
    await sleep(4500);
    swipe(UDID, mid.x, mid.y - 80 + OFF, mid.x, mid.y + 140 + OFF, 0.35); // finger down: content up
    send = await send;
  });
  const all = send.frames;
  RAW.f3 = all;
  const f = all.filter((r) => r[0] <= 2500);
  const at = (i) => { const x = f.find((r) => r[i] === 1); return x ? x[0] : null; };
  row(3, 'send: input cleared', ms(at(1)), '<= 17 ms (same frame)', at(1) !== null && at(1) <= 17);
  row(3, 'send: own bubble in the list', ms(at(2)), '<= 34 ms (the tap\'s frame or the next)', at(2) !== null && at(2) <= 34);
  const tops = f.filter((r) => r[3] >= 0).map((r) => r[3]);
  const rise = tops.length > 1 ? tops[0] - Math.min(...tops) : 0;
  row(3, 'send: bubble glides (rise px)', `${rise} px`, '> 0 (moves, not drawn in place)', rise > 0);
  const vvs = f.map((r) => r[4]);
  const closed = f.find((r) => r[4] >= Math.max(...vvs) - 2);
  row(3, 'send: keyboard closed', closed ? ms(closed[0]) : 'stays open', 'closes on the glide', !!closed);
  // A flick = the composer card's bottom moving against its direction of travel during the close.
  const cards = f.map((r) => r[5]).filter((v) => v > 0);
  let rev = 0; let dir = 0;
  // A 1 px step is layout rounding, not a visible flick: only a move of 2 px or more turns.
  for (let i = 1; i < cards.length; i++) { const dv = cards[i] - cards[i - 1]; const d = Math.abs(dv) >= 2 ? Math.sign(dv) : 0; if (d && dir && d !== dir) rev++; if (d) dir = d; }
  row(3, 'send: composer flick (reversals)', rev, '0', rev === 0, 'moves of 2 px or more');
  // A jump back = the list leaving the bottom. While the keyboard closes the window grows at the
  // bottom, so a list pinned to the bottom lowers its scrollTop by the same amount and stays 0 px
  // off (W4: the first run with real keys read that pin-keeping as a 126 px jump).
  const back = f.filter((r) => r[6] < -2 && r[7] > 4).map((r) => r[6]);
  row(3, 'send: list jumps back (px/frame)', back.length ? `${Math.min(...back)} px` : '0 px', '0', back.length === 0, 'scroll up that leaves the bottom (more than 4 px off)');
  // Read before the answer starts to grow the list (that is flow 5's business).
  const firstGrow = all.findIndex((r, k) => k > 0 && r[10] > all[k - 1][10] + 4);
  const settledSend = (firstGrow > 0 ? all.slice(0, firstGrow) : f).filter((r) => r[0] <= 2500);
  const offBottom = settledSend.length ? settledSend[settledSend.length - 1][7] : null;
  row(3, 'send: list at the bottom after', `${offBottom} px off`, '<= 4 px', offBottom !== null && offBottom <= 4);
  // The reply starts: the first frame a row follows his bubble (column 11 is its top, 99999 = none).
  // The stand-in answers ~0.9 s after it is sent, so this is the wire plus the drawing.
  const ansRow = all.find((r) => r[2] === 1 && r[11] !== 99999);
  row(3, 'send: reply row drawn', ansRow ? ms(ansRow[0]) : 'never', '<= 1500 ms (stand-in waits ~900)', !!ansRow && ansRow[0] <= 1500);

  // Flow 5: from the first frame the list grows after the bubble (the answer) to the drag.
  const bubbleAt = at(2) ?? 0;
  const dragRow = all.find((r) => r[8] === 1);
  const drag = dragRow ? dragRow[0] : null;
  const grow = all.find((r, k) => k > 0 && r[0] > bubbleAt + 200 && r[10] > all[k - 1][10]);
  // The follow stops by design when the answer's start reaches the top (owner-approved flow, as
  // Claude does): from then on the answer grows below the view and nothing follows. So the follow
  // is measured from the first growth to that stop (or the drag); the stop itself is a row.
  const STOP_TOP_PX = 80;
  const stopRow = all.find((r) => grow && r[0] >= grow[0] && r[11] <= STOP_TOP_PX);
  const end = Math.min(drag ?? Infinity, stopRow ? stopRow[0] : Infinity);
  const during = all.filter((r) => grow && r[0] >= grow[0] && r[0] < end);
  const moves = during.filter((r) => r[6] > 0).map((r) => r[6]);
  const maxStep = moves.length ? Math.max(...moves) : 0;
  // The follow is bound by TIME (Super's decision, 13 Dec): it is time based (it closes most of
  // any distance in about 60 ms), so a tall row landing in one commit makes one large step and
  // one frame far off the end. Pixels a frame and pixels behind are printed, not judged; the
  // judged rows are that the list moves at all and that it is back at the end within 300 ms.
  row(5, 'stream: the list follows', grow ? `${moves.length} moving frames` : 'no answer', '> 0', !!grow && moves.length > 0, 'while the answer grows, before the drag');
  row(5, 'stream: largest follow step', grow ? `${maxStep} px/frame` : 'no answer', 'info', null, 'time based follow: a tall row is caught up in a few frames');
  // A line can only be followed after it lands, so the frame it lands in is off by its height.
  const lag = during.length ? Math.max(...during.map((r) => r[7])) : null;
  row(5, 'stream: farthest behind', lag === null ? '-' : `${lag} px off at most`, 'info', null, 'the frame a row lands in; the bound is the catch-up time below');
  let catchUp = 0;
  for (let k = 1; k < during.length; k++) {
    if (during[k][10] <= during[k - 1][10]) continue;
    if (during[during.length - 1][0] - during[k][0] < 300) continue; // cut by the drag
    const back = during.slice(k).find((r) => r[7] <= 4);
    catchUp = Math.max(catchUp, back ? back[0] - during[k][0] : Infinity);
  }
  row(5, 'stream: back at the bottom after a line', grow ? (Number.isFinite(catchUp) ? `${catchUp} ms` : 'stays behind') : '-', '<= 300 ms', !!grow && catchUp <= 300, 'slowest catch-up after any growth');
  row(5, 'stream: follow stops at the answer\'s start', stopRow ? `${ms(stopRow[0])} (answer top ${stopRow[11]} px)` : 'not reached', 'info', null, 'by design: the answer then grows below the view; measured up to here');
  if (drag !== null) {
    const after = all.filter((r) => r[0] > drag + 600);
    const followedAgain = after.some((r) => r[6] > 0);
    row(5, 'stream: drag up stops following', followedAgain ? 'kept following' : 'stopped', 'stopped', !followedAgain);
    row(5, 'stream: down button after the drag', after.some((r) => r[9] === 1) ? 'shown' : 'missing', 'shown', after.some((r) => r[9] === 1));
  } else row(5, 'stream: drag up', 'no touch seen', '-', false);
}

/** A drag that STARTS ON A MESSAGE'S WORDS scrolls the list (owner 2026-12-14 iPhone: "yolladığım
 *  mesajın içeriğinden kaydırmaya başladığımda kaymıyor"): an answer's paragraph and his own bubble,
 *  each a real finger-down drag that must move the list up (older rows into view). */
async function flow16() {
  await sleep(1500);
  const one = async (what, sel, prep) => {
    // The owner's state: the list at the very end, following, and at rest ("Sadece en alttayken ve
    // durmuş pozisyondayken"): his own flings to the end, then a still pause.
    const box = await ev(`return __h.box(__h.scroller())`);
    for (let i = 0; i < 3; i++) { swipe(UDID, box.x, box.bottom - 60 + OFF, box.x, box.top + 80 + OFF, 0.12); await sleep(300); }
    await sleep(1800);
    if (prep) { await ev(prep); await sleep(400); }
    // A visible target well inside the list (never under the header or the composer).
    const b = await ev(String.raw`const s=__h.scroller(); const r=s.getBoundingClientRect(); const hit=[...s.querySelectorAll(${JSON.stringify(sel)})].reverse().find((x) => { const q=x.getBoundingClientRect(); return q.height > 10 && q.bottom > r.top + 80 && q.top < r.bottom - 220; }); if (!hit) return null; const q=hit.getBoundingClientRect(); const py=Math.max(q.top, r.top + 80) + 8; const t=document.elementFromPoint(q.left + Math.min(40, q.width/2), py); return { x: Math.round(q.left + Math.min(40, q.width/2)), y: Math.round(py), on: t ? (t.closest(${JSON.stringify(sel)}) ? 1 : 0) : 0, top: s.scrollTop, end: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop) };`);
    if (!b) { row(16, `drag from ${what}: list moves`, 'no target on screen', '>= 60 px', false); return; }
    swipe(UDID, b.x, b.y + OFF, b.x, b.y + 150 + OFF, 0.4);
    await sleep(1200);
    const top = await ev('return __h.scroller().scrollTop');
    const moved = Math.round(b.top - top);
    row(16, `drag from ${what}: list moves`, `${moved} px`, '>= 60 px', b.on === 1 && moved >= 60, `${b.on === 1 ? 'finger down on it' : 'finger missed it'}, ${b.end} px from the end at rest`);
  };
  await rec(16, async () => {
    await one('an answer paragraph', '.markdown-body p');
    await one('his own bubble', '.chat-msg-user-bubble');
    // A picture inside an answer (owner 2026-12-14: "Görsellerin üzerinden başlayınca kaydırma
    // kaymıyor"). The stand-in chat has none: one goes into the answer on screen at the end.
    await one('a picture in an answer', '.bar-f16-img', String.raw`const s=__h.scroller(); const r=s.getBoundingClientRect(); const x=r.left + r.width/2; let y=r.top + r.height*0.35; let at=null; for (; y < r.bottom - 240 && !at; y += 12) { const c=document.caretRangeFromPoint(x, y); if (c && c.startContainer.parentElement && c.startContainer.parentElement.closest('[data-pg-msg] .markdown-body')) at=c; } if (!at) return 0; const img=document.createElement('img'); img.className='bar-f16-img'; img.style.cssText='display:inline-block;width:220px;height:120px;background:#557;vertical-align:top'; img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="120"><rect width="220" height="120" fill="#88a"/></svg>'); at.insertNode(img); return 1;`);
    // The owner's chat: a turn running, lines arriving while the list rests at the end (the live
    // row and the streamed answer of his 22:42 recording). A line every 400 ms grows the answer.
    await one('an answer while lines arrive', '.markdown-body p', String.raw`const ps=[...__h.scroller().querySelectorAll('.markdown-body p')]; const p=ps[ps.length-1]; clearInterval(window.__f16tick); let n=0; window.__f16tick=setInterval(() => { const sp=document.createElement('span'); sp.textContent=' arriving line ' + (n++) + ' arriving line arriving line.'; p.append(sp, document.createElement('br')); }, 400); return 1;`);
    await ev('clearInterval(window.__f16tick); return 1;');
  });
}

async function flow6() {
  await sleep(3000); // the stream ends
  let gaps; let anchor; let chip;
  await rec(6, async () => {
    await ev(`window.__gaps=[]; let last=performance.now(); clearInterval(window.__gT); window.__gT=setInterval(()=>{const n=performance.now(); if(n-last>30) window.__gaps.push(Math.round(n-last)); last=n;},5); return 1;`);
    const b = await ev(`return __h.box(__h.scroller())`);
    for (let i = 0; i < 4; i++) { swipe(UDID, b.x, b.top + 150 + OFF, b.x, b.bottom - 60 + OFF, 0.12); await sleep(250); }
    await sleep(1500);
    gaps = await ev(`clearInterval(window.__gT); return window.__gaps`);
    // Older rows: put the list near the top of what is drawn (a setup write, then a still pause),
    // then one slow real drag up; the pane reveals more rows once the gesture settles. The line
    // in view must not move in the frame the rows land.
    await ev(String.raw`const s=__h.scroller(); s.scrollTop=Math.min(260, s.scrollTop); return 1;`);
    await sleep(900);
    const watch = ev(String.raw`const s=__h.scroller(); const r=s.getBoundingClientRect(); const el=document.elementFromPoint(r.left+r.width/2, r.top+r.height*0.6); const out=[]; const t0=performance.now(); while(performance.now()-t0<6000){ out.push([Math.round(performance.now()-t0), s.scrollHeight, el&&el.isConnected?Math.round(el.getBoundingClientRect().top):null]); await new Promise(q=>requestAnimationFrame(q)); } return out;`, 20000);
    await sleep(200);
    swipe(UDID, b.x, b.top + 120 + OFF, b.x, b.top + 220 + OFF, 0.6);
    const fr = await watch;
    const i = fr.findIndex((x, k) => k > 0 && x[1] > fr[k - 1][1] + 50);
    anchor = i > 0 ? { grew: true, jump: fr[i][2] === null || fr[i - 1][2] === null ? null : fr[i][2] - fr[i - 1][2], ms: fr[i][0] } : { grew: false };
    // The date chip at rest: 1.5 s after a stop, does it sit over text?
    swipe(UDID, b.x, b.bottom - 80 + OFF, b.x, b.top + 200 + OFF, 0.3);
    await sleep(2000);
    chip = await ev(String.raw`const c=document.querySelector('.pg-day-chip--current'); if(!c) return { chip:false }; const r=c.getBoundingClientRect(); const lab=c.querySelector('span')||c; const op=Math.min(+getComputedStyle(c).opacity, +getComputedStyle(lab).opacity); const over=[...document.querySelectorAll('.markdown-body p, .chat-msg-user-bubble')].some(p=>{const q=p.getBoundingClientRect(); return q.bottom>r.top && q.top<r.bottom && q.right>r.left && q.left<r.right;}); return { chip:true, op, over };`);
  });
  const worst = gaps.length ? Math.max(...gaps) : 0;
  row(6, 'fling: longest main-thread gap', `${worst} ms`, '<= 50 ms', worst <= 50, `${gaps.length} gaps > 30 ms`);
  row(6, 'older messages load: line moves', anchor.grew ? `${anchor.jump} px` : 'no load', '0 px', anchor.grew && anchor.jump !== null && Math.abs(anchor.jump) <= 2, anchor.grew ? `rows landed ${anchor.ms} ms after the drag began` : 'no rows revealed in 6 s');
  const covers = chip.chip && chip.op > 0.1 && chip.over;
  row(6, 'date chip over text at rest', chip.chip ? (covers ? `covers (opacity ${chip.op})` : 'clear') : 'no chip', 'clear', !covers);
}

async function flow7() {
  let open; let closeT; let sel;
  await rec(7, async () => {
    const p = await ev(String.raw`const s=__h.scroller(); const p=[...s.querySelectorAll('.markdown-body p')].reverse().find(x=>/^Kökü de belli/.test(x.textContent)); if(!p) return null; p.scrollIntoView({block:'center'}); await new Promise(r=>setTimeout(r,400)); return __h.box(p);`);
    if (!p) throw new Error('flow 7: the "Kökü de belli" paragraph is not in the chat');
    open = ev(String.raw`return __h.trace(1500, () => { const l=document.querySelector('.pg-msg-menu-layer'); const a=l? l.getAnimations({subtree:true}).filter(x=>x.playState==='running').length : 0; const qd=document.querySelector('[data-testid="pg-msg-quote"]'); return [ l?1:0, a, qd ? (qd.textContent||'').slice(0,20) : '' ]; })`, 20000);
    await sleep(300);
    press(UDID, p.x, p.y + OFF, 0.7);
    open = await open;
    await sleep(500);
    // One tap on the scrim must close it: tried three times (the owner needed two or three).
    closeT = [];
    for (let k = 0; k < 3; k++) {
      if (k > 0) { press(UDID, p.x, p.y + OFF, 0.7); await until(() => ev(`return !!document.querySelector('.pg-msg-menu-layer')`), 3000); await sleep(500); }
      const c = ev(String.raw`if(!document.querySelector('.pg-msg-menu-layer')) return { pre:false }; let t0=null; addEventListener('touchend',()=>{ if(t0===null) t0=performance.now(); },{capture:true,passive:true,once:true}); const end=performance.now()+3000; while(performance.now()<end){ await new Promise(r=>requestAnimationFrame(r)); if(t0!==null && !document.querySelector('.pg-msg-menu-layer')) return { pre:true, ms: Math.round(performance.now()-t0) }; } return { pre:true, ms:null };`, 10000);
      await sleep(200);
      tap(UDID, 200, 90 + OFF); // one tap on the scrim, above the menu
      closeT.push(await c);
      // Still open: close it for the next try (a second tap is what the owner had to do).
      for (let j = 0; j < 3 && await ev(`return !!document.querySelector('.pg-msg-menu-layer')`); j++) { tap(UDID, 200, 90 + OFF); await sleep(500); }
      await sleep(400);
    }
    await sleep(600);
    // Select text on the same paragraph.
    press(UDID, p.x, p.y + OFF, 0.7);
    await until(() => ev(`return !!document.querySelector('[data-testid="pg-msg-select"]')`), 3000);
    await tapEl('[data-testid="pg-msg-select"]');
    await sleep(800);
    sel = await ev(`return String(getSelection()).slice(0,40)`);
  });
  const shown = open.frames.find((r) => r[1] === 1);
  const settled = open.frames.find((r) => r[1] === 1 && r[2] === 0 && r[0] > (shown?.[0] ?? 0));
  row(7, 'long press: menu on screen', ms(shown?.[0] ?? null), 'info', null, 'from touch down, the press recognised included');
  const lift = settled && shown ? settled[0] - shown[0] : null;
  row(7, 'long press: lift animation', lift === null ? 'none' : `${lift} ms`, '30-350 ms', lift !== null && lift > 30 && lift <= 350);
  row(7, 'long press: pressed paragraph quoted', shown ? `"${shown[3]}"` : '-', '"Kökü de belli…"', !!shown && /^Kökü/.test(shown[3]));
  const oneTap = closeT.filter((c) => c.pre && c.ms !== null);
  row(7, 'one tap outside closes', `${oneTap.length} of ${closeT.length}`, `3 of 3, each <= 250 ms`, oneTap.length === closeT.length && oneTap.every((c) => c.ms <= 250), closeT.map((c) => (!c.pre ? 'closed before the tap' : c.ms === null ? 'still open' : `${c.ms} ms`)).join(', '));
  row(7, 'Select text selects that paragraph', `"${sel}"`, '"Kökü de belli…"', /^Kökü/.test(sel));
  row(7, 'tick on the menu taps', 'owner device', '-', null, 'a Simulator cannot vibrate');
}

async function flow11() {
  let gap; let drag;
  await rec(11, async () => {
    await tapEl('.chat-cmp-input');
    if (!(await until(keysUp, 4000))) row(11, 'keyboard: keys on screen', 'no keys', 'shown', false, 'the gap below is the closed composer');
    await sleep(900);
    gap = await ev(String.raw`const c=__h.q('.chat-cmp-card'); const r=c.getBoundingClientRect(); return { gap: Math.round(visualViewport.offsetTop+visualViewport.height-r.bottom), vv: Math.round(visualViewport.height), inner: innerHeight }`);
    const b = await ev(`return __h.box(__h.scroller())`);
    swipe(UDID, b.x, b.top + 60 + OFF, b.x, b.top + 200 + OFF, 0.4);
    await sleep(1200);
    drag = await ev(`return { field: __h.textField(), kb: __h.kbOpen() }`);
  });
  row(11, 'keyboard: composer to keyboard gap', `${gap.gap} px`, '0 px (above the iOS form pill)', Math.abs(gap.gap) <= 1, `visual viewport ${gap.vv} of ${gap.inner}`);
  row(11, 'keyboard: drag down on the list closes it', drag.kb ? 'stays open' : 'closed', 'closed', !drag.kb);
}

async function flow8() {
  let r;
  await rec(8, async () => {
    await ev(`const b=document.querySelector('[data-testid="pg-nav-back"]'); if (b && __h.vis(b)) b.click(); return 1;`);
    await until(() => ev(`return !!__h.q('[data-testid="pg-tab-threads"]')`), 8000);
    await tapEl('[data-testid="pg-tab-threads"]');
    await sleep(1500);
    // On top, not only in the DOM: the home's bar stays mounted under a full-screen Threads page.
    const barOnTop = `return [...document.querySelectorAll('.pg-tab-item')].some((t) => { const r=t.getBoundingClientRect(); if (!r.width) return false; const hit=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); return !!hit && t.contains(hit); })`;
    const barList = await ev(barOnTop);
    const ch = await ev(`return __h.q('[data-testid="threads-feed"] [data-testid="threads-post"]') ? 'feed' : __h.box(__h.q('[data-testid="threads-channel-all"]'))`);
    let back = null; let barFeed = null;
    if (ch) {
      if (ch !== 'feed') tap(UDID, ch.x, ch.y + OFF);
      await until(() => ev(`return !!__h.q('[data-testid="threads-feed"] [data-testid="threads-post"]')`), 10000);
      barFeed = await ev(barOnTop);
      await until(() => ev(`return !!__h.q('[data-testid="threads-feed"] [data-testid="threads-post"]')`), 10000);
      const y0 = await ev(String.raw`const f=document.querySelector('[data-testid="threads-feed"]'); const s=(function find(e){ while(e && e!==document.body){ if(e.scrollHeight>e.clientHeight+20 && /auto|scroll/.test(getComputedStyle(e).overflowY)) return e; e=e.parentElement;} return null; })(f.querySelector('[data-testid="threads-post"]')); if(!s) return null; s.scrollTop=Math.min(300, s.scrollHeight-s.clientHeight); window.__thS=s; await new Promise(r=>setTimeout(r,300)); return Math.round(s.scrollTop);`);
      const post = await ev(`return __h.box(__h.q('[data-testid="threads-feed"] [data-testid="threads-post-title"]'))`);
      if (post && y0 !== null) {
        tap(UDID, post.x, post.y + OFF);
        await until(() => ev(`return !!__h.q('[data-testid="threads-thread-panel"]')`), 8000);
        await sleep(600);
        await tapEl('[data-testid="pg-nav-back"], [data-testid="threads-thread-back"], [aria-label="Back"]').catch(() => null);
        await sleep(900);
        back = await ev(`const s=window.__thS; return s && s.isConnected ? { y0: ${y0}, y1: Math.round(s.scrollTop) } : { y0: ${y0}, y1: null }`);
      }
    }
    r = { bar: { list: ch === 'feed' ? null : barList, feed: barFeed }, back };
  });
  const seen = [r.bar.list, r.bar.feed].filter((v) => v !== null);
  row(8, 'Threads: tab bar stays', `list ${r.bar.list === null ? '-' : r.bar.list ? 'shown' : 'gone'}, feed ${r.bar.feed === null ? '-' : r.bar.feed ? 'shown' : 'gone'}`, 'shown on both', seen.length > 0 && seen.every(Boolean), 'on top (hit-tested), not only mounted');
  if (r.back) row(8, 'Threads: back returns to the same spot', r.back.y1 === null ? 'list rebuilt' : `${r.back.y1 - r.back.y0} px`, '0 px', r.back.y1 !== null && Math.abs(r.back.y1 - r.back.y0) <= 2);
  else row(8, 'Threads: back returns to the same spot', 'not measured', '0 px', false, 'no post to open');
}

/** Flow 13: a row tap to its chat (owner 2026-12-13: "Hala tıkladığında böyle takılıyor bir
 *  süre", "Hala bu ara ekran geliyor loadinglerde"), in the project on screen and in the other
 *  one. Per frame from the touchend: the tapped chat's header on screen (its opening layer or the
 *  chat itself), the list still up, "No open chats" drawn, the history drawn. */
async function tapToChat(n, label, vault) {
  const match = `/${vault}/`;
  const sel = '[data-testid="pg-list"] .pg-chat-row';
  // From the list: back from a chat first.
  await ev(`const h=document.querySelector('.pg-home-host'); if (h && h.dataset.shown !== 'true') { const b=[...document.querySelectorAll('[data-testid="pg-nav-back"]')].find(__h.vis); if (b) b.click(); } return 1;`);
  await until(() => ev(`const h=document.querySelector('.pg-home-host'); return !!h && h.dataset.shown === 'true' && !!__h.q(${JSON.stringify(sel)})`), 15000, 300);
  await sleep(1200);
  const b = await ev(`const r=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(__h.vis); const hit=r.find(x=>${match}.test(x.textContent)); if (!hit) return null; const n=hit.querySelector('.pg-chat-row-n'); const p=n && n.querySelector('.pg-chat-row-p'); const title=n ? n.textContent.slice(0, n.textContent.length - (p ? p.textContent.length : 0)).trim() : ''; return { ...__h.box(hit), title }`);
  if (!b) { row(n, `${label}: row`, 'not listed', '-', false); return; }
  const tr = ev(String.raw`return __h.trace(8000, () => {
    const home=document.querySelector('.pg-home-host'); const up = !!home && home.dataset.shown === 'true';
    const op=document.querySelector('[data-testid="pg-opening"]');
    const heads=[...document.querySelectorAll('[data-testid="pg-nav-header"]')].filter((h)=>{ if (!__h.vis(h) || (home && home.contains(h)) || getComputedStyle(h).visibility === 'hidden') return false; const tb=h.querySelector('.pg-nav-id-tx b'); const sm=h.querySelector('.pg-nav-id-tx small'); return !!tb && tb.textContent.trim() === ${JSON.stringify(b.title)} && !!sm && sm.textContent.includes(${JSON.stringify(vault)}); });
    const onTop=(el)=>{ if (!__h.vis(el)) return false; const r=el.getBoundingClientRect(); const x=Math.min(innerWidth-1,Math.max(0,r.left+r.width/2)); const y=Math.min(innerHeight-1,Math.max(0,r.top+Math.min(r.height/2,40))); const top=document.elementFromPoint(x,y); return !!top && (el===top || el.contains(top)); };
    const empty=[...document.querySelectorAll('[data-testid="chat-empty"]')].some(onTop);
    const s=__h.scroller(); const hist = !!s && __h.vis(s) && !!s.querySelector('.markdown-body, .chat-msg-user-bubble');
    return [ heads.length ? 1 : 0, up ? 1 : 0, empty ? 1 : 0, hist ? 1 : 0, op ? 1 : 0 ]; }, 'touchend')`, 30000);
  await sleep(300);
  tap(UDID, b.x, b.y + OFF);
  const r = await tr;
  RAW[`f${n}-${label}`] = r;
  const first = (f) => { const x = r.frames.find(f); return x ? x[0] : null; };
  const head = first((x) => x[1] === 1 && x[2] === 0);
  row(n, `${label}: tap to its header, list gone`, ms(head), '<= 100 ms', head !== null && head <= 100, 'the tapped chat\'s own header (opening layer or chat), from the touchend');
  const held = r.frames.filter((x) => x[2] === 1).length;
  row(n, `${label}: list held under the finger`, held ? `${first((x) => x[2] === 0) ?? 'whole trace'} ms` : 'none', 'info', null);
  const empty = r.frames.filter((x) => x[3] === 1);
  row(n, `${label}: "No open chats" on top`, empty.length ? `${empty.length} frames` : 'none', 'none', empty.length === 0, empty.length ? `${empty[0][0]}-${empty[empty.length - 1][0]} ms after the tap` : '');
  const hist = first((x) => x[4] === 1 && x[5] === 0);
  row(n, `${label}: history on screen`, ms(hist), 'info', null, 'the opening layer gone, the chat\'s messages drawn');
}
async function flow13() {
  await rec(13, async () => {
    await tapToChat(13, 'same project', 'orchard');
    await tapToChat(13, 'other project', 'lighthouse');
  });
}

// Flow 17 (owner 2026-12-27): a picture and a voice note are downloaded once. Safari is closed
// between the looks, as the installed app is; a changed picture is fetched, never shown old.
const KEPT_VOICE = join(ORCHARD, 'notes', 'voice.wav');
const KEPT_PICTURE = join(ORCHARD, 'notes', 'picture.png');
const KEPT_CLIP = join(ORCHARD, 'notes', 'clip.mp4');
function seedFiles() {
  mkdirSync(dirname(KEPT_VOICE), { recursive: true });
  const n = 16000 * 6;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin(i / 12) * 3000), 44 + i * 2);
  writeFileSync(KEPT_VOICE, wav);
  copyFileSync(join(REPO, 'dashboard', 'public', 'icons', 'icon-512.png'), KEPT_PICTURE);
  // About 20 MB of noise: a clip nobody plays must not cost its whole weight (needs ffmpeg).
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=640x360:d=20,geq=random(1)*255:128:128', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-maxrate', '8M', '-bufsize', '8M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', KEPT_CLIP], { env: { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin` } });
}
async function flow17(origin) {
  const look = async () => {
    quitSafari(UDID); await sleep(1200);
    openUrl(UDID, `${origin}/?vault=orchard`);
    await waitPage(30000);
    await until(() => ev('return !!navigator.serviceWorker.controller'), 15000, 300);
    await sleep(1500);
    const t = Date.now();
    await ev(String.raw`document.getElementById('kept17')?.remove(); const b=document.createElement('button'); b.id='kept17'; b.textContent='Play'; b.style.cssText='position:fixed;z-index:2147483647;left:40px;top:300px;width:300px;height:120px;font-size:30px';
      const u=(p)=>'/api/agent/file?path='+encodeURIComponent(p)+'&raw=1&vault=orchard'; const s=window.__k17={};
      const i=new Image(); i.onload=()=>{s.w=i.naturalWidth}; i.onerror=()=>{s.w=-1}; i.src=u('notes/picture.png');
      b.onclick=()=>{ const a=window.__a17=new Audio(u('notes/voice.wav')); a.onseeked=()=>{s.seeked=a.currentTime}; a.onended=()=>{s.ended=true}; a.onerror=()=>{s.err=a.error&&a.error.code}; a.ontimeupdate=()=>{ if(a.currentTime>0.4&&!s.playing){ s.playing=true; s.dur=a.duration; a.currentTime=4.8; } }; a.play().catch((e)=>{s.err=String(e)}); };
      document.body.appendChild(b); return true;`);
    await tapEl('#kept17');
    await until(() => ev('return !!(window.__k17.ended || window.__k17.err)'), 20000, 300);
    const seen = await ev('return window.__k17');
    await sleep(1500);
    await ev("document.getElementById('kept17')?.remove(); return true");
    const hit = EV.hitsSince(t).filter((h) => h.path === '/api/agent/file');
    return { seen, hit, kb: Math.round(hit.filter((h) => h.status === 200 || h.status === 206).reduce((a, h) => a + h.bytes, 0) / 1024) };
  };
  const say = (l) => `${l.kb} KB (${l.hit.map((h) => h.status).join(' ')})`;
  const fine = (l) => l.seen.w > 0 && l.seen.ended === true && l.seen.seeked > 4;
  const a = await look();
  row(17, 'files: the first look', say(a), 'info', null, JSON.stringify(a.seen));
  const b = await look();
  row(17, 'files: the look after the app was closed', say(b), '0 KB, still drawn, played and sought', b.kb === 0 && b.hit.length > 0 && fine(b), JSON.stringify(b.seen));
  const clip = statSync(KEPT_CLIP, { throwIfNoEntry: false });
  // `page=0` is left alone by the worker: what Safari itself takes of a clip nobody plays.
  if (clip) for (const [name, extra] of [['past the worker', '&page=0'], ['through it', '']]) {
    const t = Date.now();
    await ev(String.raw`const v=window.__v17=document.createElement('video'); v.muted=true; v.playsInline=true; v.preload='metadata'; v.style.cssText='position:fixed;z-index:2147483647;left:20px;top:200px;width:200px'; v.src='/api/agent/file?path='+encodeURIComponent('notes/clip.mp4')+'&raw=1&vault=orchard${extra}#t=0.1'; document.body.appendChild(v); return true;`.replace('${extra}', extra));
    await sleep(8000);
    const ready = await ev('return window.__v17.readyState');
    await ev("const v=window.__v17; v.removeAttribute('src'); v.load(); v.remove(); return true");
    await sleep(2500);
    const got = EV.hitsSince(t).filter((h) => h.path === '/api/agent/file');
    row(17, `files: a clip drawn, not played, ${name}`, `${Math.round(got.reduce((a, h) => a + h.bytes, 0) / 1024)} KB of ${Math.round(clip.size / 1024)} KB`, 'info', null, `readyState ${ready}; ${got.map((h) => `${h.status}:${h.bytes}`).join(' ')}`);
  }
  copyFileSync(join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png'), KEPT_PICTURE);
  const c = await look();
  row(17, 'files: a picture that changed on the Mac', `${c.seen.w} px wide`, '192 px (the new one)', c.seen.w === 192, say(c));
}

// ── run ──────────────────────────────────────────────────────────────────────────────────────
let server = null; let proxy = null; let tunnel = null; let code = 1;
try {
  UDID = pickDevice();
  ensureCompanion(UDID);
  console.log(`· Simulator ${UDID}\n· build ${CLI}\n· scratch ${SCRATCH}`);
  setupScratch();
  seedFiles();
  // The long chat's transcript exists before the server starts, as the owner's chats do: one
  // written after it, into a folder its transcript index has not swept yet, reads empty for up to
  // a sweep (60 s; W4 saw 13 s) and the phone's first reads landed in that window.
  const LONG = randomUUID();
  longTranscript(ORCHARD, LONG);
  // Flow 13's chat in the other project: a running chat its row opens across projects.
  const OTHER = randomUUID();
  longTranscript(LIGHTHOUSE, OTHER);
  const port = await freePort();
  // The rig measures the owner's real path (Mac mode's own quick tunnel); a scratch HOME opens none unless told.
  server = await startServer({ cli: CLI, cwd: ORCHARD, home: HOME, port, logFile: join(SCRATCH, 'server.log'), extraEnv: { DREAMCONTEXT_VERIFY_REAL_TUNNEL: '1' } });
  const setup = await mac(port, 'POST', 'setup', {});
  if (setup.status !== 200) throw new Error(`Mac mode setup: ${JSON.stringify(setup.json).slice(0, 200)}`);
  const { WebSocket: NodeWs } = await import('ws');
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=orchard&bypass=0&sessionId=${LONG}`);
  await new Promise((r) => { ws.on('open', r); ws.on('error', r); });
  const ws2 = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=lighthouse&bypass=0&sessionId=${OTHER}`);
  await new Promise((r) => { ws2.on('open', r); ws2.on('error', r); });
  // The long chat must be a running chat the phone lists before anything is measured.
  const listed = await until(async () => { const r = await fetch(`http://127.0.0.1:${port}/api/agent/live-chats?vault=orchard`); return r.ok && (await r.text()).includes(LONG); }, 30000, 500);
  if (!listed) throw new Error('the long chat never showed in /api/agent/live-chats (setup)');
  // --settle: how long the resumed chat runs on the Mac before the phone looks (default 3 s; 0
  // reproduces the chat opened right after its resume, which drew empty on cut d).
  await sleep(Number(arg('--settle', '3000')));
  const started = await mac(port, 'POST', 'start', { vaults: ['orchard', 'lighthouse'] });
  if (started.status !== 200 || !started.json.url) throw new Error(`Mac mode start: ${JSON.stringify(started.json).slice(0, 200)}`);
  const macHost = new URL(started.json.url).host;
  const cf = await until(async () => serverTunnel(server.pid), 10000, 300);
  if (!cf) throw new Error('could not find the Mac-mode tunnel process (its phone listener port)');
  proxy = await startBridgeProxy({ upstream: cf.port, upstreamHost: macHost });
  EV = proxy;
  let origin = `http://127.0.0.1:${proxy.port}`;
  if (!flag('--loopback')) {
    tunnel = await openOwnTunnel(cf.bin, proxy.port, join(SCRATCH, 'cf-home'));
    origin = tunnel.url;
  }
  console.log(`· Mac mode ${started.json.url} (phone listener :${cf.port}); measured address ${origin}`);
  const link = (await mac(port, 'POST', 'qr')).json.url;
  const signIn = link.replace(/^https?:\/\/[^/]+/, origin);

  console.log('· sign in (the one-time link), first open');
  quitSafari(UDID); await sleep(1000);
  openUrl(UDID, signIn);
  let home = await until(() => ev('return !!document.querySelector(\'[data-testid="pg-home"]\')', 3000), 45000, 500);
  if (!home) throw new Error('sign-in: the phone home never showed (see the Simulator)');
  await until(() => ev('return window.__simMarks.list !== null'), 15000, 300);
  const first = await ev('return window.__simMarks');
  await calibrate();
  console.log(`· page top at ${OFF} pt on the screen`);
  if (flag('--serve')) {
    const ctl = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', async () => { try { res.end(JSON.stringify(await ev(b))); } catch (e) { res.end(`THROW ${e.message}`); } }); });
    await new Promise((r) => ctl.listen(Number(process.env.SIM_EVAL_PORT || 5299), '127.0.0.1', r));
    console.log(`· serving: ${origin}\n· eval: POST http://127.0.0.1:${ctl.address().port}/ (scripts/verify/ios-sim/ev.sh); Ctrl-C ends`);
    await new Promise(() => {});
  }
  console.log(`\n════ bar (${LABEL})`);
  const fe0 = first.emptyList.filter((t) => first.list === null || t < first.list);
  row(1, 'first open (no cache): shell / list', `${ms(first.shell)} / ${ms(first.list)}`, 'info', null, 'from the sign-in link, its redirect included');
  row(1, 'first open (no cache): false "No chats yet"', fe0.length ? `${fe0[0]}-${fe0[fe0.length - 1]} ms` : 'none', 'none', fe0.length === 0);
  const run = async (n, fn) => { if (!FLOWS.includes(n)) return; try { await fn(); } catch (e) { row(n, `flow ${n}`, 'ERROR', '-', false, String(e.message).slice(0, 140)); } };
  await run(1, () => flow1(origin));
  await run(2, flow2);
  if (FLOWS.includes(3) || FLOWS.includes(5)) await run(3, flow3and5);
  await run(14, flow14);
  await run(15, flow15);
  await run(16, flow16);
  await run(6, flow6);
  await run(7, flow7);
  await run(11, flow11);
  await run(8, flow8);
  await run(13, flow13);
  await run(12, () => flow12(origin));
  await run(17, () => flow17(origin));
  row(4, 'voice: tick when recording starts', 'owner device', '-', null, 'iOS 26.5 web: no tick (L1)');
  row(9, 'notification: web push when closed', 'owner device', '-', null);
  row(10, 'Home Screen widget tap', 'owner device', '-', null, 'opens Safari (L3)');
  writeFileSync(join(OUT, 'bar.json'), JSON.stringify({ label: LABEL, cli: CLI, at: new Date().toISOString(), origin, udid: UDID, results, raw: RAW }, null, 2));
  const failed = results.filter((r) => r.ok === false);
  console.log(`\n${failed.length ? `${failed.length} below the bar` : 'every measured flow meets the bar'}; recordings and shots in ${OUT}`);
  code = failed.length ? 1 : 0;
} catch (e) {
  console.error('bar failed:', e?.stack || e);
  // Stopped in its own setup (sign-in, tunnel, calibration: a system dialog over Safari swallows
  // the probe's tap) before any flow measured: HARNESS, it tested nothing (builder heavy's 78).
  if (results.length === 0) code = 78;
} finally {
  tunnel?.child.kill();
  proxy?.close();
  if (server) server.kill('SIGTERM');
  await sleep(1200);
  if (!flag('--keep')) rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(code);
}
void copyFileSync;
