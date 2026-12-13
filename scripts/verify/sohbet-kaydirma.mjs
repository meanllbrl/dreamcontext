#!/usr/bin/env node
/**
 * THE PHONE CHAT'S SCROLL, MEASURED FRAME BY FRAME (owner 2026-12-13: "double scroll yapıyor",
 * "klavye açılıyor, fırlıyor, zıplıyor", "kayma hızı çok yavaş", "Telegram'da kaymıyor").
 *
 *   npm run build && node scripts/verify/sohbet-kaydirma.mjs
 *   ENGINES=webkit node scripts/verify/sohbet-kaydirma.mjs       (one engine; default chromium,webkit)
 *   SHOTS_DIR=<dir>: screenshots, the 390 px recordings and the numbers (default tmp/verify-sohbet-kaydirma)
 *
 * The real dashboard server (scratch HOME and vault, Mac mode over the loopback stand-in for
 * cloudflared), the desktop window in Chromium (it holds the Super's socket), a scripted `claude`
 * as the Super, and a PHONE (iPhone 13, 390x844, touch) signed in through the phone listener that
 * opens the Super chat as its mirror. Before the app loads, the page is instrumented: every
 * programmatic scroll write is logged with its caller, and every animation frame records the
 * offset, the distance to the bottom and how far the rows on screen moved.
 *
 * WHAT A FRAME MAY DO. A list has two honest ways to change: keep its bottom edge (the distance to
 * the end stays, rows move: a follow, a keyboard) or keep its rows (rows stay, the distance grows:
 * content arriving under a reader). A frame where BOTH move is a JUMP: the view went somewhere.
 * Jumps in a row are one RUN. The checks, per case:
 *   open            no jump after the first drawn frame, whatever loads later (slow pictures)
 *   question        the card is brought into view by at most one run
 *   field / keys    a tap on a field moves nothing; the keyboard (the viewport made shorter) keeps
 *                   the bottom edge on every frame, the focused field stays on screen, and the
 *                   keyboard going away puts the view back
 *   incoming        at the bottom the view stays at the bottom; scrolled up nothing moves
 *   own send        text, photo and voice alike: the view goes to the end, his message on screen
 *   stream          thinking, steps, text, a tool row, the end: never upward, never back and forth,
 *                   never trailing the end by more than LAG_PX
 *   plain chat      an ordinary chat (not the Super), the keyboard up on a list barely taller than
 *                   his message: his send rests at the end and the streamed answer is followed
 *   every case      no run longer than RUN_MS, no flick (there and back within two frames)
 *
 * HONEST LIMIT: the keyboard is a shorter viewport, not iOS's own animation, and the voice send
 * uses Chromium's fake microphone (WebKit skips that one case). Collect, don't fail fast.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { crc32, deflateSync } from 'node:zlib';
import { back, chatShown, drawerShown, newChat, openSuper, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(REPO, 'package.json'));
const playwright = require('playwright');
const { TraceMap, originalPositionFor } = require('@jridgewell/trace-mapping');
const CLI = process.env.CLI_PATH || join(REPO, 'dist', 'index.js');
const SHOTS = process.env.SHOTS_DIR || join(REPO, 'tmp', 'verify-sohbet-kaydirma');
const ENGINES = (process.env.ENGINES || 'chromium,webkit').split(',');
/** The longest a move may take, and how far a frame may be off before it counts. */
const RUN_MS = 320;
const PX = 2;
/** Readings closer than this are the same frame on a 60 Hz screen. */
const FRAME_MIN_MS = 5;
/** The farthest a following view may trail the end (a few lines). */
const LAG_PX = 160;
const KEYBOARD = 336;
const VIEW = { width: 390, height: 844 };
const SAID = 'Telefondan sesli mesaj, kaydırma denemesi.';
const fails = [];
/** Rows that are red only in the test browser, printed as such and never counted as a failure. */
const testBrowserOnly = [];

const RAPOR = (tag) => [
  `**Durum ${tag}: bugünkü durum**`,
  'Ödeme sayfasını üç adıma böldüm: sepet, adres, kart. Her adım kendi alanlarını doğruluyor, geri dönünce girilen bilgiler korunuyor. Eski tek sayfalı akış yerinde duruyor, yenisi ayar ile açılıyor.',
  '**Ne bitti**\n\n- Sepet adımı: ürün adedi değişince toplam anında güncelleniyor.\n- Adres adımı: posta kodundan il ve ilçe kendiliğinden doluyor.\n- Kart adımı: hatalı kart numarası alanın altında, sade bir cümleyle söyleniyor.\n- 14 dosya değişti, testlerin hepsi yeşil.',
  '**Ne kaldı**\n\n- Yıllık plan seçilince gösterilecek indirim. Fiyat sayfası ve ödeme özeti bu sayıya bağlı.\n- Kart reddedilince gösterilen mesajların son hali.\n- Telefonda klavye açıkken "Devam" düğmesinin görünür kalması.',
  '**Ölçtüğüm**\n\nGeçen hafta ödeme sayfasına gelen 100 kişiden 31\'i ödemeyi bitirdi. Yeni akışın denemesinde bu sayı 38. Fark en çok adres adımından geliyor: eski sayfada en çok orada bırakılıyordu.',
].join('\n\n');

/** The scripted `claude`: the Super answers by the first word of his message. */
const standin = (FRAMES, REPORTS) => `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
const RAPOR = ${RAPOR.toString()};
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
let brief = '';
try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'child';
const convo = at('--resume') || at('--session-id') || '';
const sid = convo || 'kaydirma-' + process.pid;
const persist = (type, content) => {
  if (!convo) return;
  const dir = join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, convo + '.jsonl'), JSON.stringify({ type, cwd: process.cwd(), sessionId: convo, uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
};
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  return { args: args.join(' '), status: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const report = (o) => appendFileSync(${JSON.stringify(REPORTS)}, JSON.stringify({ role, pid: process.pid, t: Date.now(), ...o }) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const shq = (a) => /^[A-Za-z0-9_.\\/:=-]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\\\''") + "'";
const bashCall = (...args) => {
  const id = 'toolu_' + (++seq) + '_' + process.pid;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: ['dreamcontext', ...args].map(shq).join(' '), description: 'Ask the owner' } }] } });
  const r = cli(...args);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: r.out.trim() }], is_error: r.status !== 0 }] } });
  return r;
};
/** A step: a thinking block (streamed), then a Read tool call and its result. */
async function step(i) {
  out({ type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant' } } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Dosyaya bakıyorum ' + i } } });
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Dosyaya bakıyorum ' + i, signature: 'x' }] } });
  out({ type: 'stream_event', event: { type: 'message_stop' } });
  await sleep(350);
  const id = 'toolu_r' + (++seq) + '_' + process.pid;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: '/src/odeme/adim' + i + '.ts' } }] } });
  await sleep(450);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'export const adim' + i + ' = 1;\\n'.repeat(5) }] }] } });
  await sleep(250);
}
const say = (text) => { const block = [{ type: 'text', text }]; persist('assistant', block); out({ type: 'assistant', message: { role: 'assistant', content: block } }); };
const askOwner = (tag) => bashCall('super', 'ask', 'Yıllık planda indirim yüzde kaç olsun? (' + tag + ')',
  '--title', 'Ödeme akışı → yıllık plan indirimi',
  '--description', 'Fiyat sayfası ve ödeme özeti bu sayıya bağlı; seçince ikisini de bitiririm.',
  '--option', '%15::Yıllık 122 dolar, kişi başı gelir yüksek kalır',
  '--option', '%20::Yıllık 115 dolar, daha çok kişi yıllığa geçer',
  '--option', 'İndirim yok::Yıllık plan aylığın 12 katı');
async function stream(text, perTick = 70) {
  out({ type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant' } } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  const stepN = Math.ceil(text.length / 60);
  for (let i = 0; i < text.length; i += stepN) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + stepN) } } });
    await sleep(perTick);
  }
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  say(text);
  out({ type: 'stream_event', event: { type: 'message_stop' } });
}
async function superTurn(text, all) {
  const ref = (/<owner-msg ref="([^"]+)"/.exec(all) || [])[1];
  const head = ref ? '<!-- re:' + ref + ' -->\\n' : '';
  if (text.startsWith('[super handover]')) { report({ kind: 'handover' }); return 'Devraldım.'; }
  if (text.startsWith('[super answer]')) { report({ kind: 'answer' }); await sleep(300); return 'Tamam, not aldım.'; }
  if (text.startsWith('[super')) { report({ kind: 'event', text: text.slice(0, 60) }); return ''; }
  const m = /(?:^|\\n)\\s*(KISA|RES|TUR|UZUN) ?(\\S*)/.exec(all);
  if (!m) {
    // Anything else (a voice take, a photo): a step, then a short answer.
    report({ kind: 'other', text: all.slice(0, 300) });
    await sleep(400);
    await step('o' + seq);
    say(head + 'Aldım, bakıyorum.');
    return '';
  }
  const [, what, tag] = m;
  report({ kind: 'turn-start', what, tag });
  if (what === 'KISA') { await sleep(400); say(head + 'Not aldım (' + tag + ').'); return ''; }
  if (what === 'RES') {
    await sleep(300);
    say(head + 'Üç ekran görüntüsü (' + tag + '):\\n\\n![Sepet](docs/kay-1.png)\\n\\n![Adres](docs/kay-2.png)\\n\\n![Kart](docs/kay-3.png)\\n\\nÜçü de 390 pikselde alındı.');
    return '';
  }
  // TUR: a wait, steps, a long streamed report, then a question card. UZUN: the same, no question.
  await sleep(700);
  for (let i = 0; i < 3; i++) await step(tag + i);
  report({ kind: 'streaming', tag });
  await stream(head + RAPOR(tag));
  await sleep(400);
  if (what === 'TUR') report({ kind: 'asked', r: askOwner(tag) });
  return '';
}
/** An ordinary chat: UZUN streams the long report, anything else is a one-word answer. */
async function childTurn(all) {
  const m = /(?:^|\\n)\\s*UZUN ?(\\S*)/.exec(all);
  if (!m) return 'ok';
  report({ kind: 'turn-start', what: 'UZUN', tag: m[1] });
  // Long enough for the keyboard to be gone before the first line (the check reads the rest between).
  await sleep(2500);
  report({ kind: 'streaming', tag: m[1] });
  await stream(RAPOR(m[1]));
  return '';
}
let running = false;
let chain = Promise.resolve();
async function turn(blocks) {
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
  let said = 'ok';
  try { said = role === 'super' ? await superTurn(blocks[0] ?? '', blocks.join('\\n')) : await childTurn(blocks.join('\\n')); } catch (e) { said = 'error ' + e; }
  if (said) say(said);
  out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  report({ kind: 'turn-end', said });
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
    if (!blocks.length) continue;
    appendFileSync(${JSON.stringify(FRAMES)}, JSON.stringify({ role, pid: process.pid, t: Date.now(), blocks, folded: running }) + '\\n');
    persist('user', blocks.map((text) => ({ type: 'text', text })));
    if (running) continue;
    running = true;
    chain = chain.then(() => turn(blocks)).finally(() => { running = false; });
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
`;

/** `whisper-server` stand-in: every take is the same sentence. */
const WHISPER = `#!${process.execPath}
const http = require('node:http');
const argv = process.argv.slice(2);
const port = Number(argv[argv.indexOf('--port') + 1]);
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/inference') {
    req.on('data', () => {});
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ text: ' ${SAID} ', language: 'turkish', segments: [{ start: 0, end: 3, avg_logprob: -0.08, no_speech_prob: 0.02 }] })); });
    return;
  }
  res.writeHead(200); res.end('ok');
}).listen(port, '127.0.0.1');
`;

/** In the page, BEFORE the app: scroll writes with their callers, and one record per frame. */
const INSTRUMENT = `(() => {
  if (window.__sk) return;
  Error.stackTraceLimit = 40;
  const S = window.__sk = { log: [], frames: [], lastInput: -1e9, scen: 'open', writesThisFrame: 0 };
  const now = () => Math.round(performance.now() * 10) / 10;
  const isSc = (el) => !!(el && el.classList && el.classList.contains('chat-scroll'));
  const scOf = (el) => { const sc = el && el.closest ? el.closest('.chat-scroll') : null; return isSc(sc) ? sc : null; };
  const stack = () => (new Error().stack || '').split('\\n').slice(2, 30).map((s) => s.trim());
  const inputAge = () => Math.round(performance.now() - S.lastInput);
  for (const k of ['wheel', 'touchstart', 'touchmove', 'keydown', 'pointerdown', 'mousedown']) window.addEventListener(k, () => { S.lastInput = performance.now(); }, { capture: true, passive: true });
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, enumerable: d.enumerable, get: d.get, set(v) {
    if (!isSc(this) || S.mine) return d.set.call(this, v);
    const from = d.get.call(this);
    d.set.call(this, v);
    S.writesThisFrame++;
    if (S.log.length < 4000) S.log.push({ k: 'set', t: now(), scen: S.scen, from: Math.round(from), to: Math.round(d.get.call(this)), stack: stack() });
  } });
  const wrap = (name) => { const orig = Element.prototype[name]; Element.prototype[name] = function (...a) {
    const sc = name === 'scrollIntoView' ? scOf(this) : (isSc(this) ? this : null);
    if (!sc) return orig.apply(this, a);
    const from = d.get.call(sc);
    const r = orig.apply(this, a);
    S.writesThisFrame++;
    if (S.log.length < 4000) S.log.push({ k: name, t: now(), scen: S.scen, from: Math.round(from), to: Math.round(d.get.call(sc)), args: JSON.stringify(a).slice(0, 80), stack: stack() });
    return r;
  }; };
  for (const n of ['scrollTo', 'scrollBy', 'scrollIntoView']) wrap(n);
  // Which rows of the list came and went, and when (no layout is read here): a row that leaves a
  // commit before its stand-in arrives is what makes the list dip and the browser pull the offset back.
  const nameOf = (n) => (n.nodeType !== 1 ? '#text' : (n.getAttribute('data-testid') || String(n.className).split(' ')[0] || n.tagName.toLowerCase()) + (n.hidden ? '[hidden]' : ''));
  new MutationObserver((recs) => {
    const parts = [];
    for (const r of recs) {
      const t = r.target;
      if (!t.classList || !t.closest || !t.closest('.chat-scroll-inner')) continue;
      const depth = t.classList.contains('chat-scroll-inner') ? '' : nameOf(t) + '>';
      for (const n of r.addedNodes) parts.push('+' + depth + nameOf(n));
      for (const n of r.removedNodes) parts.push('-' + depth + nameOf(n));
    }
    if (parts.length && S.log.length < 4000) S.log.push({ k: 'mut', t: now(), scen: S.scen, from: 0, to: 0, what: parts.slice(0, 12).join(' ') });
  }).observe(document, { childList: true, subtree: true });
  // SK_PROBE=1 (diagnosis only: it reads the layout at every change, which a judged run must not):
  // the offset and both heights at each DOM or attribute change, so a pull-back nobody wrote can
  // be laid beside the change that made it.
  if (${process.env.SK_PROBE ? 'true' : 'false'}) {
    S.probe = [];
    let was = '';
    new MutationObserver((recs) => {
      const sc = window.__skSc && window.__skSc();
      if (!sc) return;
      const cur = Math.round(d.get.call(sc)) + '/' + sc.scrollHeight + '/' + sc.clientHeight;
      if (cur === was) return;
      const parts = [];
      for (const r of recs) {
        if (parts.length >= 10) break;
        const t = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (!t) continue;
        const name = nameOf(t) + (t.closest && t.closest('.chat-scroll') ? '(in)' : '');
        if (r.type === 'attributes') parts.push(name + '@' + r.attributeName + '=' + String(t.getAttribute(r.attributeName)).slice(0, 40));
        else if (r.type === 'childList') parts.push(name + ':' + [...r.addedNodes].map((n) => '+' + nameOf(n)).join('') + [...r.removedNodes].map((n) => '-' + nameOf(n)).join(''));
        else parts.push(name + ':text');
      }
      if (S.probe.length < 6000) S.probe.push({ t: now(), scen: S.scen, was, cur, what: parts.join(' | ') });
      was = cur;
    }).observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    // WHO FORCED THE LAYOUT that moved the offset: every layout read is wrapped, and the first one
    // that finds the list's offset lower than at the read before it is kept with its caller and the
    // list's height as that layout saw it (a list shorter for a moment clamps the offset).
    S.reads = [];
    let scEl = null; let lastTop = null; let inRead = false;
    const shGet = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight').get;
    setInterval(() => { inRead = true; try { scEl = window.__skSc(); } finally { inRead = false; } }, 200);
    const seen = (api) => {
      if (inRead || !scEl || !scEl.isConnected) return;
      inRead = true;
      try {
        const t = d.get.call(scEl);
        if (lastTop !== null && t < lastTop - 60 && performance.now() - S.lastInput > 400 && S.reads.length < 30) S.reads.push({ t: now(), scen: S.scen, api, from: Math.round(lastTop), to: Math.round(t), sh: shGet.call(scEl), stack: stack() });
        lastTop = t;
      } finally { inRead = false; }
    };
    const wrapGet = (proto, name) => { const g = Object.getOwnPropertyDescriptor(proto, name); if (!g || !g.get) return; Object.defineProperty(proto, name, { ...g, get() { seen(name); return g.get.call(this); } }); };
    for (const n of ['scrollHeight', 'clientHeight', 'clientWidth', 'scrollWidth']) wrapGet(Element.prototype, n);
    for (const n of ['offsetHeight', 'offsetTop', 'offsetWidth', 'offsetLeft', 'offsetParent']) wrapGet(HTMLElement.prototype, n);
    const st0 = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    Object.defineProperty(Element.prototype, 'scrollTop', { ...st0, get() { seen('scrollTop'); return st0.get.call(this); } });
    for (const n of ['getBoundingClientRect', 'getClientRects']) { const o = Element.prototype[n]; Element.prototype[n] = function (...a) { seen(n); return o.apply(this, a); }; }
    const gcs = window.getComputedStyle; window.getComputedStyle = function (...a) { seen('getComputedStyle'); return gcs.apply(this, a); };
    // WHAT IS AT THE PLACE THE BROWSER WENT TO: on a scroll nobody wrote that moved the list up,
    // the focus and every node of the list whose top, clearance line or middle sits at the new view.
    S.pulls = [];
    const desc = (e) => !e ? null : (e.tagName + '.' + String(e.className).split(' ').slice(0, 2).join('.') + (e.getAttribute('data-testid') ? '#' + e.getAttribute('data-testid') : '') + (e.id ? '@' + e.id : ''));
    for (const k of ['focusin', 'focusout']) document.addEventListener(k, (e) => { if (S.pulls.length < 60) S.pulls.push({ t: now(), scen: S.scen, k, el: desc(e.target), inList: !!(e.target.closest && e.target.closest('.chat-scroll')) }); }, true);
    let prevTop = null;
    document.addEventListener('scroll', (e) => {
      const sc = e.target;
      if (!isSc(sc)) return;
      inRead = true;
      try {
        const t = d.get.call(sc);
        if (prevTop !== null && t < prevTop - 60 && performance.now() - S.lastInput > 400 && S.pulls.length < 60) {
          const v = sc.getBoundingClientRect(); const hits = [];
          for (const n of sc.querySelectorAll('*')) {
            const r = n.getBoundingClientRect(); if (!r.height) continue;
            const top = r.top - v.top; const mid = top + r.height / 2;
            const how = Math.abs(top) <= 3 ? 'top' : Math.abs(top - 64) <= 3 ? 'top-64' : Math.abs(mid - v.height / 2) <= 3 ? 'middle' : Math.abs(r.bottom - v.bottom) <= 3 ? 'bottom' : '';
            if (how && hits.length < 14) hits.push(how + ' ' + desc(n) + ' h' + Math.round(r.height) + ' pos:' + gcs.call(window, n).position);
          }
          const a = document.activeElement; const ar = a && a.getBoundingClientRect ? a.getBoundingClientRect() : null;
          const sel = window.getSelection(); const sn = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
          S.pulls.push({ t: now(), scen: S.scen, k: 'pull', from: Math.round(prevTop), to: Math.round(t), active: desc(a), activeBox: ar ? [Math.round(ar.left), Math.round(ar.top), Math.round(ar.width), Math.round(ar.height)] : null, activeInList: !!(a && a.closest && a.closest('.chat-scroll')), selection: desc(sn), selInList: !!(sn && sn.closest && sn.closest('.chat-scroll')), hits });
        }
        prevTop = t;
      } finally { inRead = false; }
    }, true);
  }
  // A touch event the page can read (touches[0].clientY). Desktop WebKit cannot construct a Touch:
  // there a plain event carries the same lists.
  window.__skTouch = (el, type, x, y) => {
    const end = type === 'touchend';
    try {
      const t = new Touch({ identifier: 7, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
      el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: end ? [] : [t], targetTouches: end ? [] : [t], changedTouches: [t] }));
    } catch {
      const t = { identifier: 7, target: el, clientX: x, clientY: y, pageX: x, pageY: y };
      const e = new Event(type, { bubbles: true, cancelable: true });
      for (const [k, v] of [['touches', end ? [] : [t]], ['targetTouches', end ? [] : [t]], ['changedTouches', [t]]]) Object.defineProperty(e, k, { value: v });
      el.dispatchEvent(e);
    }
  };
  window.__skSc = () => [...document.querySelectorAll('.chat-scroll')].filter((e) => e.getBoundingClientRect().height > 0).sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0] || null;
  // A stuck row (the day chip) rides the view, not the content: it never says how far the rows moved.
  const rides = new WeakMap();
  const ridesContent = (el) => { let v = rides.get(el); if (v === undefined) { const p = getComputedStyle(el).position; v = p !== 'sticky' && p !== 'fixed' && p !== 'absolute'; rides.set(el, v); } return v; };
  const rowsOf = (sc) => { const inner = sc.querySelector('.chat-scroll-inner'); return inner ? [...inner.children].filter((c) => !c.classList.contains('chat-reply-lines') && ridesContent(c)) : []; };
  let last = null; let held = [];
  // A frame is read as it is PAINTED: inside the frame's own rendering step, after the layout and
  // after the app's ResizeObserver (where the pane corrects the offset before the paint). A hidden
  // mark changes its width every animation frame, and an observer on it, made AFTER the pane's (and
  // made again when the list is mounted anew), is called last in that step. A reading taken from a
  // task instead (after the paint) can fall between a change and its same-frame correction: WebKit
  // showed 8 and 44 px "jumps" that were never on screen (13 Dec).
  const mark = document.createElement('div');
  mark.style.cssText = 'position:fixed;left:-9px;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none';
  let ro = null; let roFor = null; let roAge = 0; let wide = false;
  const tick = () => {
    const sc = window.__skSc();
    if (!mark.isConnected) document.documentElement.appendChild(mark);
    // A new list, and once more a few frames on (its own observer is made in an effect after mount).
    if (sc !== roFor) { roFor = sc; roAge = 0; }
    if (!ro || roAge === 0 || roAge === 12) { ro?.disconnect(); ro = new ResizeObserver(read); ro.observe(mark); }
    roAge++;
    wide = !wide;
    mark.style.width = wide ? '2px' : '1px';
    requestAnimationFrame(tick);
  };
  const read = () => {
    const sc = window.__skSc();
    if (sc) {
      const v = sc.getBoundingClientRect();
      const st = d.get.call(sc);
      const cur = { st: Math.round(st), sh: sc.scrollHeight, ch: sc.clientHeight };
      // How far the rows he was looking at moved on screen since the last frame.
      let dA = null;
      for (const h of held) { if (h.el.isConnected) { dA = Math.round((h.el.getBoundingClientRect().top - v.top - h.top) * 10) / 10; break; } }
      const rows = rowsOf(sc);
      held = [];
      for (const el of rows) { const r = el.getBoundingClientRect(); if (r.bottom > v.top + 1 && r.height > 0) { held.push({ el, top: r.top - v.top }); if (held.length >= 4) break; } if (r.top > v.bottom) break; }
      if (!last || cur.st !== last.st || cur.sh !== last.sh || cur.ch !== last.ch || (dA !== null && Math.abs(dA) >= 1)) {
        const tail = rows[rows.length - 1];
        S.frames.push({ t: now(), scen: S.scen, ...cur, gap: Math.round(cur.sh - st - cur.ch), dA, rows: rows.length, writes: S.writesThisFrame, inputAge: inputAge(),
          tail: tail ? (String(tail.className).split(' ')[0] + ':' + Math.round(tail.getBoundingClientRect().height)) : '' });
        last = cur;
      }
    } else { last = null; held = []; }
    S.writesThisFrame = 0;
  };
  requestAnimationFrame(tick);
})();`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const readNd = (p) => { try { return readFileSync(p, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const until = async (page, fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); } return false; };

/** A flat PNG, so a message has pictures that take a moment to load. */
function png(w, h, [r, g, b]) {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(body) >>> 0); return Buffer.concat([len, body, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

// ── the callers of a write, by source ─────────────────────────────────────────────────────
const ASSETS = join(REPO, 'dist', 'dashboard', 'assets');
const maps = new Map();
const mapFor = (file) => {
  if (!maps.has(file)) { const p = join(ASSETS, `${file}.map`); maps.set(file, existsSync(p) ? new TraceMap(readFileSync(p, 'utf-8')) : null); }
  return maps.get(file);
};
const writerOf = (st) => {
  const out = [];
  for (const raw of st || []) {
    const m = /(https?:\/\/[^\s)]+?):(\d+):(\d+)\)?$/.exec(raw);
    if (!m) continue;
    const tm = mapFor(m[1].split('/').pop().split('?')[0]);
    if (!tm) continue;
    const o = originalPositionFor(tm, { line: Number(m[2]), column: Number(m[3]) - 1 });
    if (!o.source || /node_modules|react-dom|scheduler/.test(o.source)) continue;
    out.push(`${o.source.split('/').slice(-1)[0]}:${o.line}${o.name ? ` ${o.name}` : ''}`);
    if (out.length >= 4) break;
  }
  return out.join(' < ');
};

/**
 * What the frames of one case say. A JUMP: the rows moved and the distance to the end changed in
 * the same frame. `dir` up: the rows went down the screen (the view moved towards the start).
 */
function judge(read) {
  // Readings closer together than a screen can show (headless Chromium draws on demand, and a
  // reading can land between a change and the correction of the same frame) are ONE frame: its
  // rows moved by their sum, and it rests where the last one does.
  const frames = [];
  for (const f of read) {
    const g = frames[frames.length - 1];
    if (g && f.t - g.t0 < FRAME_MIN_MS && g.dA !== null && f.dA !== null) Object.assign(g, f, { t0: g.t0, t: g.t, dA: Math.round((g.dA + f.dA) * 10) / 10 });
    else frames.push({ ...f, t0: f.t });
  }
  const jumps = [];
  let prev = null;
  for (const f of frames) {
    if (prev && f.dA !== null && Math.abs(f.dA) >= PX && Math.abs(f.gap - prev.gap) >= PX) jumps.push({ t: f.t, d: f.dA, gap: f.gap, tail: f.tail });
    prev = f;
  }
  const runs = [];
  for (const j of jumps) {
    const r = runs[runs.length - 1];
    if (r && j.t - r.end <= 90) { r.end = j.t; r.dist += j.d; r.n++; r.steps.push(Math.round(j.d)); } else runs.push({ start: j.t, end: j.t, dist: j.d, n: 1, steps: [Math.round(j.d)] });
  }
  for (const r of runs) { r.ms = Math.round(r.end - r.start + 16); r.dist = Math.round(r.dist); r.dir = r.dist > 0 ? 'up' : 'down'; r.steps = r.steps.slice(0, 12); }
  // A flick: there and back within two frames.
  let flicks = 0;
  for (let i = 1; i < jumps.length; i++) {
    const a = jumps[i - 1]; const b = jumps[i];
    if (b.t - a.t <= 60 && Math.sign(a.d) !== Math.sign(b.d) && Math.abs(a.d + b.d) <= 0.3 * Math.max(Math.abs(a.d), Math.abs(b.d)) && Math.abs(a.d) >= 8) flicks++;
  }
  // Rows gone for a frame: the content shrinks and is back at once.
  let blinks = 0;
  for (let i = 2; i < frames.length; i++) {
    const a = frames[i - 2]; const b = frames[i - 1]; const c = frames[i];
    // The SAME rows gone for a frame and back (the list's tail is the same row before and after).
    // A row that leaves a frame before a DIFFERENT one arrives under it (the Working line, then an
    // event line) is two changes, not a blink: no row he was reading moved, and `flicks` judges that.
    if (c.t - a.t <= 80 && b.sh - a.sh <= -24 && c.sh - b.sh >= 24 && Math.abs(c.sh - a.sh) <= 0.5 * Math.abs(b.sh - a.sh) && a.tail === c.tail) blinks++;
  }
  const gaps = frames.map((f) => f.gap);
  // While the view follows (it moved down this frame), how far it trails the end, and its largest step.
  let lag = 0; let step = 0;
  for (let i = 1; i < frames.length; i++) { const d = frames[i].st - frames[i - 1].st; if (d > 0 && frames[i].t - frames[i - 1].t < 60) { lag = Math.max(lag, frames[i].gap); step = Math.max(step, d); } }
  return { frames: frames.length, lag, step, runs, up: runs.filter((r) => r.dir === 'up').length, longest: Math.max(0, ...runs.map((r) => r.ms)), flicks, blinks, gapMin: gaps.length ? Math.min(...gaps) : null, gapMax: gaps.length ? Math.max(...gaps) : null };
}

async function runOne(engine) {
  const OUT = join(SHOTS, engine);
  const ok = (name, pass, detail = '') => { console.log(`  ${pass ? '✓' : '✗'} [${engine}] ${name}${!pass && detail ? `\n      ${String(detail).slice(0, 1200)}` : ''}`); if (!pass) fails.push(`${engine}: ${name}`); return !!pass; };
  /** A row that Playwright's WebKit build fails for a reason of its own (`why` says which, and
   *  what proves real iOS does not): judged as ever in every other engine, and in WebKit printed
   *  with `~` and listed at the end instead of failing the run. Never for a row real iOS fails. */
  const okButTestWebKit = (name, pass, detail, why) => {
    if (engine !== 'webkit' || pass) return ok(name, pass, detail);
    console.log(`  ~ [${engine}] ${name} (test browser only)\n      ${why}\n      ${String(detail).slice(0, 600)}`);
    testBrowserOnly.push(`${engine}: ${name}`);
    return false;
  };
  const SCRATCH = join(tmpdir(), `dc-kaydirma-${process.pid}-${engine}`);
  const HOME = join(SCRATCH, 'home');
  const PROJ = join(SCRATCH, 'acme-app');
  const FRAMES = join(SCRATCH, 'frames.ndjson');
  const REPORTS = join(SCRATCH, 'reports.ndjson');
  const TAKE = join(SCRATCH, 'take.wav');
  const MODEL = join(SCRATCH, 'ggml-base.bin');
  const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('DREAMCONTEXT_'))), HOME, DREAMCONTEXT_DESKTOP: '1' });
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'docs'), OUT, join(OUT, 'video')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'classic' }));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  [[214, 226, 255], [255, 232, 214], [220, 245, 226]].forEach((c, i) => writeFileSync(join(PROJ, 'docs', `kay-${i + 1}.png`), png(780, 520, c)));
  writeFileSync(join(SCRATCH, 'foto.png'), png(600, 800, [200, 210, 240]));
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  for (const [name, body] of [['claude', standin(FRAMES, REPORTS)], ['whisper-server', WHISPER]]) { const p = join(HOME, '.local', 'bin', name); writeFileSync(p, body); chmodSync(p, 0o755); }
  writeFileSync(MODEL, Buffer.alloc(2_000_000));
  const voiceRig = engine === 'chromium' && spawnSync('say', ['-o', TAKE, '--data-format=LEI16@16000', SAID]).status === 0 && existsSync(TAKE);
  const added = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme-app', PROJ], { env: env(), encoding: 'utf-8' });
  if (added.status !== 0) throw new Error(`vaults add failed: ${added.stderr || added.stdout}`);
  const port = await freePort();
  const whisperPort = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env(), PATH, DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1',
      DREAMCONTEXT_WHISPER_BIN: join(HOME, '.local', 'bin', 'whisper-server'), DREAMCONTEXT_WHISPER_MODEL: MODEL, DREAMCONTEXT_WHISPER_PORT: String(whisperPort) },
  });
  const log = createWriteStream(join(OUT, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 60_000; Date.now() < end;) { try { if ((await fetch(`${base}/`)).ok) break; } catch { /* not up */ } await sleep(300); }
  const api = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'x-dreamcontext-vault': 'acme-app', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const reports = () => readNd(REPORTS);
  const count = (kind) => reports().filter((r) => r.kind === kind).length;
  const deskBrowser = await playwright.chromium.launch();
  const phoneBrowser = await playwright[engine].launch(engine === 'chromium' && voiceRig
    ? { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${TAKE}`] } : {});
  const desk = await (await deskBrowser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' })).newPage();
  const result = { engine, cases: {}, verdicts: {} };
  const errors = [];
  const contexts = [];
  let phone = null;
  /** A phone: a fresh context (an empty HTTP cache), signed in as the same device, its pictures slow. */
  const openPhone = async (state, name) => {
    const ctx = await phoneBrowser.newContext({ ...playwright.devices['iPhone 13'], viewport: VIEW, colorScheme: 'dark', locale: 'en-US',
      ...(engine === 'chromium' && voiceRig ? { permissions: ['microphone'] } : {}),
      ...(state ? { storageState: state } : {}), recordVideo: { dir: join(OUT, 'video', name), size: VIEW } });
    contexts.push({ ctx, name });
    await ctx.addInitScript(INSTRUMENT);
    await ctx.route(/kay-\d\.png/, async (route) => { const n = Number(/kay-(\d)/.exec(route.request().url())[1]); await sleep(500 + n * 350); await route.continue().catch(() => {}); });
    const p = await ctx.newPage();
    p.on('console', (m) => { if (m.type() === 'error') errors.push(`[${name}] ${m.text().slice(0, 300)}`); });
    p.on('pageerror', (e) => errors.push(`[${name}] ${String(e?.stack || e).slice(0, 700)}`));
    // WebKit drops a Secure cookie on the plain-http loopback (the real phone is on https): the
    // sign-in cookie is kept by hand, without the flag.
    if (engine === 'webkit') p.on('response', async (r) => {
      for (const h of await r.headersArray().catch(() => [])) {
        if (h.name.toLowerCase() !== 'set-cookie' || !/;\s*Secure/i.test(h.value)) continue;
        const pair = h.value.split(';')[0];
        const i = pair.indexOf('=');
        if (i < 1 || !pair.slice(i + 1)) continue;
        await ctx.addCookies([{ name: pair.slice(0, i).trim(), value: pair.slice(i + 1), domain: new URL(r.url()).hostname, path: '/', httpOnly: true, secure: false, sameSite: 'Lax' }]).catch(() => {});
      }
    });
    return { ctx, p };
  };
  const scen = (name) => phone.evaluate((n) => { window.__sk.scen = n; }, name);
  const drain = () => phone.evaluate(() => { const S = window.__sk; const o = { log: S.log, frames: S.frames }; S.log = []; S.frames = []; return o; });
  const view = () => phone.evaluate(() => {
    const sc = window.__skSc(); if (!sc) return null;
    const v = sc.getBoundingClientRect();
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return r.height ? { top: Math.round(r.top - v.top), bottom: Math.round(r.bottom - v.top), h: Math.round(r.height) } : null; };
    const own = [...sc.querySelectorAll('.chat-scroll-inner > [data-item-id], .chat-scroll-inner > [data-testid="pending-voice"]')].filter((e) => e.querySelector('.chat-msg-user, [class*="msg-user"]') || /user/.test(e.className));
    const cards = [...sc.querySelectorAll('[data-testid="super-question-card"]')];
    const f = document.activeElement;
    return { st: Math.round(sc.scrollTop), gap: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight), ch: sc.clientHeight, sh: sc.scrollHeight,
      lastOwn: box(own[own.length - 1]), lastOwnText: (own[own.length - 1]?.innerText || '').trim().slice(0, 60), card: box(cards[cards.length - 1]),
      focus: f && f !== document.body ? { tag: f.tagName, cls: String(f.className).slice(0, 40), box: box(f) } : null,
      pill: [...document.querySelectorAll('[data-testid="super-new"], .chat-jump')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => (e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 40)) };
  });
  /** Close a case: its frames and writes, judged. */
  const finish = async (name, extra = {}) => {
    const { log: wr, frames } = await drain();
    const mine = (x) => x.scen === name;
    const writes = wr.filter(mine).map((e) => ({ k: e.k, t: e.t, from: e.from, to: e.to, by: e.k === 'mut' ? e.what : writerOf(e.stack) }));
    const v = judge(frames.filter(mine));
    const writers = {};
    for (const w of writes) if (Math.abs(w.to - w.from) >= 1) writers[w.by || w.k] = (writers[w.by || w.k] || 0) + 1;
    const probe = await phone.evaluate(() => { const S = window.__sk; const o = S.probe || []; if (S.probe) S.probe = []; return o; });
    const reads = (await phone.evaluate(() => { const S = window.__sk; const o = S.reads || []; if (S.reads) S.reads = []; return o; })).filter(mine).map((r) => ({ ...r, by: writerOf(r.stack), stack: r.stack.slice(0, 14) }));
    const pulls = (await phone.evaluate(() => { const S = window.__sk; const o = S.pulls || []; if (S.pulls) S.pulls = []; return o; })).filter(mine);
    for (const r of pulls) console.log(`  · [probe] ${name}: ${JSON.stringify(r)}`);
    for (const r of reads) console.log(`  · [probe] ${name}: a layout read (${r.api}) found the offset ${r.from} -> ${r.to}, list height ${r.sh}: ${r.by}`);
    result.cases[name] = { ...extra, frames: frames.filter(mine), writes, ...(probe.length ? { probe: probe.filter(mine) } : {}), ...(reads.length ? { reads } : {}) };
    result.verdicts[name] = { ...v, writers, ...extra };
    console.log(`  · ${name} ${JSON.stringify({ runs: v.runs.map((r) => `${r.dir} ${r.dist}px ${r.ms}ms ${r.n}f`), flicks: v.flicks, blinks: v.blinks, gap: [v.gapMin, v.gapMax] })}`);
    return v;
  };
  /** The checks every case shares. `runs`: how many moves the case may make. */
  const calm = (name, v, { runs = 0, up = 0 } = {}) => {
    ok(`${name}: at most ${runs} move${runs === 1 ? '' : 's'}`, v.runs.length <= runs, JSON.stringify(v.runs));
    ok(`${name}: no move upward nobody asked for`, v.up <= up, JSON.stringify(v.runs));
    ok(`${name}: no move longer than ${RUN_MS} ms`, v.longest <= RUN_MS, JSON.stringify(v.runs));
    ok(`${name}: no flick, no rows gone for a frame`, v.flicks === 0 && v.blinks === 0, JSON.stringify({ flicks: v.flicks, blinks: v.blinks }));
  };
  const field = () => phone.locator('.chat-cmp-input:visible').first();
  const say = async (text) => { const i = field(); await i.click(); await i.fill(text); await phone.waitForTimeout(120); await submit(phone); };
  const deskSay = async (text) => { const i = desk.locator('[data-super-slot="centre"] .chat-cmp-input').first(); await i.click(); await i.fill(text); await desk.keyboard.press('Enter'); };
  const turnDone = async (n, ms = 60000) => until(phone, async () => count('turn-end') > n, ms);
  const keyboard = async (up) => { await phone.setViewportSize(up ? { width: VIEW.width, height: VIEW.height - KEYBOARD } : VIEW); await phone.waitForTimeout(700); };
  /** A finger dragging the list: touch events for the pane's own "he moved" signal, the offset by hand. */
  const drag = async (dy) => phone.evaluate(async (dy) => {
    const sc = window.__skSc(); const S = window.__sk; const r = sc.getBoundingClientRect();
    const x = r.left + r.width / 2; let y = r.top + r.height / 2;
    const touch = (type, yy) => window.__skTouch(sc, type, x, yy);
    touch('touchstart', y);
    const steps = 12;
    for (let i = 0; i < steps; i++) { y += dy / steps; touch('touchmove', y); S.mine = true; sc.scrollTop -= dy / steps; S.mine = false; await new Promise((res) => requestAnimationFrame(res)); }
    touch('touchend', y);
  }, dy);
  const toBottom = async () => {
    const btn = phone.locator('[data-testid="super-new"]:visible, .chat-jump:visible').first();
    if (await btn.count()) { await btn.click().catch(() => {}); await phone.waitForTimeout(700); }
    await phone.evaluate(async () => { const sc = window.__skSc(); const S = window.__sk; if (!sc) return; if (sc.scrollHeight - sc.scrollTop - sc.clientHeight > 1) { const r = sc.getBoundingClientRect(); window.__skTouch(sc, 'touchstart', r.left + 20, r.top + 20); window.__skTouch(sc, 'touchend', r.left + 20, r.top + 20); S.mine = true; sc.scrollTop = sc.scrollHeight; S.mine = false; } });
    await phone.waitForTimeout(600);
  };
  const quiet = async (ms = 1500) => { await phone.waitForTimeout(ms); };
  const shot = (name) => phone.screenshot({ path: join(OUT, `${name}.png`) });

  try {
    // ── the desktop hands a chat over; the Super is up ──
    await desk.goto(`${base}/?vault=acme-app`, { waitUntil: 'domcontentloaded' });
    await desk.waitForTimeout(3000);
    for (let i = 0; i < 3; i++) { await desk.keyboard.press('Escape'); await desk.waitForTimeout(150); }
    if (!(await desk.locator('.agent-surface.expanded').count())) {
      const nav = desk.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
      if (await nav.count()) { await nav.click().catch(() => {}); await desk.waitForTimeout(1500); }
    }
    if (!(await desk.locator('.chat-cmp-input:visible').count())) await desk.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    await until(desk, async () => (await desk.locator('.chat-cmp-input:visible').count()) > 0, 30000);
    await desk.locator('.chat-cmp-input:visible').first().fill('merhaba');
    await desk.keyboard.press('Enter');
    await until(desk, async () => readNd(FRAMES).some((f) => f.role === 'child'), 30000);
    await desk.waitForTimeout(1500);
    await desk.locator('[data-testid="super-handover-btn"]:visible, [data-testid="drawer-super-row"]:visible').first().click();
    if (!ok('the Super took the hand-over', await until(desk, async () => count('handover') > 0, 60000))) throw new Error('no hand-over');
    await until(desk, async () => (await desk.locator('[data-super-slot="centre"] .chat-cmp-input').count()) > 0, 30000);
    await api('POST', '/api/handsfree/mac/setup', {});
    const started = await api('POST', '/api/handsfree/mac/start', { vaults: ['acme-app'] });
    ok('Mac mode starts', started.status === 200, JSON.stringify(started.json).slice(0, 200));
    const qr = (await api('POST', '/api/handsfree/mac/qr')).json.url;

    // ── a first phone signs in and fills the chat: short turns, pictures, a long report ──
    ({ p: phone } = await openPhone(null, '0-seed'));
    await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (engine === 'webkit' && !(await until(phone, async () => phone.url().includes('vault=acme-app'), 4000))) await phone.goto(new URL('/?vault=acme-app', phone.url()).href, { waitUntil: 'domcontentloaded' }).catch(() => {});
    ok('the phone signed in through the phone listener', await until(phone, async () => phone.url().includes('vault=acme-app'), 25000), phone.url());
    const home = phone.url();
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    await phone.waitForTimeout(1200);
    if (!(await chatShown(phone)) || !(await field().count())) await openSuper(phone, 'acme-app');
    if (!ok('the Super chat opens on the phone', await until(phone, async () => (await field().count()) > 0 && !(await drawerShown(phone)), 20000))) throw new Error('no phone chat');
    for (const text of ['KISA h1', 'RES r1', 'KISA h2', 'UZUN u1', 'RES r2', 'KISA h3']) { const n = count('turn-end'); await say(text); await turnDone(n); await phone.waitForTimeout(500); }
    await toBottom();
    await quiet(2500);
    const state = await contexts[0].ctx.storageState();
    await contexts[0].ctx.close();

    // ── OPEN, nothing new: one landing, whatever loads later ──
    console.log(`open-read ${engine}`);
    ({ p: phone } = await openPhone(state, '1-open-read'));
    await phone.goto(home, { waitUntil: 'domcontentloaded' });
    await phone.waitForTimeout(1500);
    if (!(await chatShown(phone)) || !(await field().count())) await openSuper(phone, 'acme-app');
    await until(phone, async () => (await field().count()) > 0, 20000);
    await quiet(5000);
    const openRead = await view();
    await shot('1-open-read');
    {
      const { log: wr, frames } = await drain();
      const drawn = frames.filter((f) => f.rows > 0);
      const v = judge(drawn);
      result.cases['open-read'] = { frames, writes: wr.map((e) => ({ k: e.k, t: e.t, from: e.from, to: e.to, by: writerOf(e.stack) })), end: openRead };
      result.verdicts['open-read'] = { ...v, end: openRead };
      console.log(`  · open-read ${JSON.stringify({ runs: v.runs.map((r) => `${r.dir} ${r.dist}px ${r.ms}ms ${r.n}f`), flicks: v.flicks, blinks: v.blinks, gap: [v.gapMin, v.gapMax], frames: drawn.length })}`);
      calm('open (nothing new)', v, { runs: 0 });
      ok('open (nothing new): the list was drawn', drawn.length > 0 && !!openRead);
      ok('open (nothing new): it rests at the end', !!openRead && openRead.gap <= PX, JSON.stringify(openRead));
      ok('open (nothing new): at the end on every frame, pictures loading or not', v.gapMax !== null && v.gapMax <= PX, JSON.stringify({ gapMax: v.gapMax }));
    }
    await contexts[1].ctx.close();

    // ── OPEN, with a report and a question that came while the phone was away ──
    console.log(`open-new ${engine}`);
    let n = count('turn-end');
    await deskSay('TUR A');
    await until(desk, async () => count('turn-end') > n, 60000);
    await desk.waitForTimeout(1500);
    ({ p: phone } = await openPhone(state, '2-main'));
    await phone.goto(home, { waitUntil: 'domcontentloaded' });
    await phone.waitForTimeout(1500);
    if (!(await chatShown(phone)) || !(await field().count())) await openSuper(phone, 'acme-app');
    await until(phone, async () => (await field().count()) > 0, 20000);
    await quiet(5000);
    const openNew = await view();
    await shot('2-open-new');
    {
      const { log: wr, frames } = await drain();
      const drawn = frames.filter((f) => f.rows > 0);
      const v = judge(drawn);
      result.cases['open-new'] = { frames, writes: wr.map((e) => ({ k: e.k, t: e.t, from: e.from, to: e.to, by: writerOf(e.stack) })), end: openNew };
      result.verdicts['open-new'] = { ...v, end: openNew };
      console.log(`  · open-new ${JSON.stringify({ runs: v.runs.map((r) => `${r.dir} ${r.dist}px ${r.ms}ms ${r.n}f`), flicks: v.flicks, blinks: v.blinks, gap: [v.gapMin, v.gapMax], end: openNew })}`);
      // One move: the landing on the question, once the read marks are in.
      calm('open (a report and a question waiting)', v, { runs: 1, up: 1 });
      ok('open (a report and a question waiting): the list was drawn', drawn.length > 0 && !!openNew);
    }

    // ── the question: its button brings the card into view, once ──
    console.log(`question ${engine}`);
    await scen('question');
    const pill = phone.locator('[data-testid="super-new"]:visible, .chat-jump:visible').first();
    const before = await view();
    if (!before?.card || before.card.top < 0 || before.card.bottom > before.ch) { if (await pill.count()) await pill.click().catch(() => {}); }
    await quiet(1200);
    let card = phone.locator('[data-testid="super-question-card"]:visible').last();
    const atCard = await view();
    await shot('3-question');
    {
      const v = await finish('question', { before, after: atCard });
      calm('question', v, { runs: 1, up: 1 });
      ok('question: its card is on screen', !!atCard?.card && atCard.card.bottom > 40 && atCard.card.top < atCard.ch - 40, JSON.stringify(atCard));
    }

    // ── a tap on the card's own-answer field, then the keyboard ──
    console.log(`card-field ${engine}`);
    await scen('card-tap');
    const own = card.locator('input:not([type="radio"]):not([type="checkbox"]), textarea').last();
    const hasOwn = (await own.count()) > 0;
    ok('the card has a field for his own answer', hasOwn);
    if (hasOwn) {
      const b0 = await view();
      await own.tap();
      await quiet(900);
      const b1 = await view();
      const vt = await finish('card-tap', { before: b0, after: b1 });
      calm('tap on the card\'s field', vt, { runs: 0 });
      ok('tap on the card\'s field: the list did not move', Math.abs(b1.st - b0.st) <= PX, `${b0.st} -> ${b1.st}`);
      await scen('card-keys');
      await keyboard(true);
      const b2 = await view();
      await shot('4-card-keyboard');
      const vk = await finish('card-keys', { before: b1, after: b2 });
      calm('keyboard up on the card\'s field', vk, { runs: 0 });
      ok('keyboard up on the card\'s field: the bottom edge is kept on every frame', vk.gapMin !== null && Math.abs(vk.gapMin - b1.gap) <= PX && Math.abs(vk.gapMax - b1.gap) <= PX, JSON.stringify({ gap: b1.gap, min: vk.gapMin, max: vk.gapMax }));
      ok('keyboard up on the card\'s field: the field he types in is on screen', !!b2.focus?.box && b2.focus.box.top >= 0 && b2.focus.box.bottom <= b2.ch + 1, JSON.stringify(b2.focus));
      await scen('card-keys-down');
      await phone.evaluate(() => document.activeElement?.blur?.());
      await keyboard(false);
      const b3 = await view();
      const vd = await finish('card-keys-down', { after: b3 });
      calm('keyboard down', vd, { runs: 0 });
      ok('keyboard down: the view is back where it was', Math.abs(b3.st - b1.st) <= PX, `${b1.st} -> ${b3.st}`);
    }

    // ── the composer at the end: a tap, the keyboard up and down ──
    console.log(`composer-keys ${engine}`);
    await toBottom();
    await drain();
    await scen('composer-keys');
    const c0 = await view();
    await field().tap();
    await phone.waitForTimeout(500);
    await keyboard(true);
    const c1 = await view();
    await shot('5-composer-keyboard');
    await phone.evaluate(() => document.activeElement?.blur?.());
    await keyboard(false);
    const c2 = await view();
    {
      const v = await finish('composer-keys', { before: c0, up: c1, down: c2 });
      calm('composer and keyboard at the end', v, { runs: 0 });
      ok('composer and keyboard at the end: at the end on every frame', v.gapMax !== null && v.gapMax <= PX, JSON.stringify({ gapMax: v.gapMax }));
    }

    // ── his text while the question still waits under the list: his message is what he sees ──
    console.log(`send-with-card ${engine}`);
    await scen('send-with-card');
    n = count('turn-end');
    await say('KISA s1');
    await phone.waitForTimeout(700);
    const s1 = await view();
    await shot('5b-sent-with-card-waiting');
    await turnDone(n);
    await quiet(1500);
    {
      const v = await finish('send-with-card', { sent: s1 });
      calm('his text, a question waiting', v, { runs: 1 });
      ok('his text, a question waiting: his message is on screen', !!s1.lastOwn && s1.lastOwn.top >= -PX && s1.lastOwn.bottom <= s1.ch + PX && /s1/.test(s1.lastOwnText), JSON.stringify(s1));
    }
    await phone.evaluate(() => document.activeElement?.blur?.());

    // He answers the card (not judged: the answer's own path is another check's).
    await scen('answer');
    card = phone.locator('[data-testid="super-question-card"]:visible').last();
    if (await card.count()) {
      n = count('turn-end');
      await card.scrollIntoViewIfNeeded().catch(() => {});
      await card.getByText('%20', { exact: true }).first().tap().catch(() => {});
      await phone.waitForTimeout(300);
      await card.getByRole('button', { name: /Submit|Gönder/ }).tap().catch(() => {});
      ok('the question card leaves once answered', await until(phone, async () => (await phone.locator('[data-testid="super-question-card"]:visible').count()) === 0, 20000));
      await turnDone(n, 20000);
    }
    await quiet(1200);

    // ── his text at the end: the view stays at the end, the answer follows ──
    console.log(`send-text ${engine}`);
    await toBottom();
    await drain();
    await scen('send-text');
    n = count('turn-end');
    await say('KISA s1b');
    await phone.waitForTimeout(700);
    const s2 = await view();
    await turnDone(n);
    await quiet(1500);
    const s3 = await view();
    {
      const v = await finish('send-text', { sent: s2, end: s3 });
      calm('his text at the end', v, { runs: 1 });
      ok('his text at the end: his message is on screen', !!s2.lastOwn && s2.lastOwn.top >= -PX && s2.lastOwn.bottom <= s2.ch + PX, JSON.stringify(s2));
      ok('his text at the end: the short answer is on screen too, at the end', s3.gap <= PX, JSON.stringify(s3));
    }
    await phone.evaluate(() => document.activeElement?.blur?.());

    // ── he sent a message and rests at the end; he leaves the chat and comes back (owner 13 Dec:
    //    "Ben mesaj atmıştım zaten en aşağıdayım. Sonra çıkıyorum gidiyorum beni en üste atıyor") ──
    console.log(`leave-return ${engine}`);
    {
      const reopen = async () => {
        // Always through the Super's row: another chat may be the one on screen.
        if (!(await drawerShown(phone))) await back(phone);
        await openSuper(phone, 'acme-app');
        await until(phone, async () => (await chatShown(phone)) && (await field().count()) > 0, 20000);
        await quiet(3000);
      };
      const ways = [
        ['to the home and back', async () => { await back(phone); await quiet(1500); }],
        ['to the home, a reply came meanwhile', async () => {
          await back(phone); await quiet(500);
          const k = count('turn-end'); await deskSay('KISA lr1'); await until(desk, async () => count('turn-end') > k, 30000); await quiet(1500);
        }],
        ['another chat opened, then back', async () => {
          await newChat(phone, 'acme-app'); await quiet(2500);
          await back(phone); await quiet(1200);
        }],
        ['the app closed and opened again', async () => { await quiet(300); await phone.reload({ waitUntil: 'domcontentloaded' }); await quiet(1500); }],
        ['the app closed right after his message', async () => {
          const k = count('turn-end'); await say('KISA lr2'); await phone.waitForTimeout(150);
          await phone.reload({ waitUntil: 'domcontentloaded' }); await until(desk, async () => count('turn-end') > k, 30000); await quiet(1500);
        }],
      ];
      let i = 0;
      for (const [tag, away] of ways) {
        i += 1;
        await toBottom();
        await quiet(400);
        const l0 = await view();
        await away();
        await reopen();
        const l1 = await view();
        if (i === 1) await shot('5c-left-and-back');
        result.cases[`leave-return-${i}`] = { frames: [], writes: [], before: l0, end: l1 };
        console.log(`  · leave-return ${tag} ${JSON.stringify({ before: l0 && { st: l0.st, gap: l0.gap }, after: l1 && { st: l1.st, gap: l1.gap, sh: l1.sh, pill: l1.pill } })}`);
        ok(`left at the end, ${tag}: he was at the end`, !!l0 && l0.gap <= PX, JSON.stringify(l0));
        ok(`left at the end, ${tag}: back at the end, never at the top or an old unread line`, !!l1 && l1.gap <= PX, JSON.stringify(l1));
      }
      // Scrolled up, he leaves and comes back: where he left.
      await drain();
      await scen('drag');
      await drag(700);
      await quiet(900);
      const m0 = await view();
      await back(phone); await quiet(1500);
      await reopen();
      const m1 = await view();
      console.log(`  · leave-return scrolled up ${JSON.stringify({ before: m0 && { st: m0.st, gap: m0.gap }, after: m1 && { st: m1.st, gap: m1.gap } })}`);
      ok('left scrolled up, to the home and back: he was up', !!m0 && m0.gap > 200, JSON.stringify(m0));
      ok('left scrolled up, to the home and back: where he left', !!m1 && Math.abs(m1.st - m0.st) <= PX, `${m0?.st} -> ${m1?.st}`);
      // The owner's case: a long report came while he was up (unread), he goes down to the end
      // once and leaves within a second. Reaching the end read it all: back at the end.
      {
        const k = count('turn-end');
        await deskSay('UZUN lr3');
        // The Mac's window is open beside him but not in front (as on his desk): it reads nothing
        // for him. In front, its own bottom would move the chat's one read line and hide the case.
        await desk.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
        await until(desk, async () => count('turn-end') > k, 60000);
        await quiet(1200);
        const q0 = await view();
        // Down in one go (the button, else a fling), and gone well inside the one-second dwell.
        const down = phone.locator('[data-testid="super-new"]:visible, .chat-jump:visible').first();
        const t0 = Date.now();
        if (await down.count()) await down.click().catch(() => {});
        else await drag(-4000);
        await until(phone, async () => ((await view())?.gap ?? 99) <= PX, 600);
        await phone.waitForTimeout(250);
        const q1 = await view();
        ok('he went to the end once and left within a second: it took under 900 ms', Date.now() - t0 < 900, `${Date.now() - t0} ms`);
        await phone.reload({ waitUntil: 'domcontentloaded' });
        await quiet(1500);
        await reopen();
        const q2 = await view();
        await shot('5d-read-at-the-end-then-left');
        console.log(`  · leave-return went to the end once ${JSON.stringify({ up: q0 && { st: q0.st, gap: q0.gap, pill: q0.pill }, end: q1 && { st: q1.st, gap: q1.gap }, back: q2 && { st: q2.st, gap: q2.gap, sh: q2.sh, pill: q2.pill } })}`);
        ok('a report came while he was up: it was below him', !!q0 && q0.gap > 400, JSON.stringify(q0));
        ok('he went to the end once and left within a second: he was at the end', !!q1 && q1.gap <= PX, JSON.stringify(q1));
        ok('he went to the end once and left within a second: back at the end, not on the old unread line', !!q2 && q2.gap <= PX, JSON.stringify(q2));
        ok('he went to the end once and left within a second: no Unread line is drawn', (await phone.locator('[data-unread-first]').count()) === 0);
        await desk.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); });
      }
      await toBottom();
      await quiet(600);
      await drain();
    }

    // ── scrolled up: a message from elsewhere moves nothing ──
    console.log(`incoming-up ${engine}`);
    await scen('drag');
    await drag(700);
    await quiet(900);
    await drain();
    await scen('incoming-up');
    const u0 = await view();
    n = count('turn-end');
    await deskSay('KISA d1');
    await until(desk, async () => count('turn-end') > n, 30000);
    await quiet(2000);
    const u1 = await view();
    await shot('6-incoming-scrolled-up');
    {
      const v = await finish('incoming-up', { before: u0, after: u1 });
      calm('scrolled up, a message arrives', v, { runs: 0 });
      ok('scrolled up, a message arrives: he was up', u0.gap > 200, JSON.stringify(u0));
      ok('scrolled up, a message arrives: the list did not move', Math.abs(u1.st - u0.st) <= PX, `${u0.st} -> ${u1.st}`);
      ok('scrolled up, a message arrives: a button says so', u1.pill.length > 0, JSON.stringify(u1.pill));
    }

    // ── scrolled up, he sends: the view goes to the end, once and fast ──
    console.log(`send-up ${engine}`);
    await scen('send-up');
    n = count('turn-end');
    await phone.evaluate((t) => { const i = [...document.querySelectorAll('.chat-cmp-input')].find((e) => e.getBoundingClientRect().height > 0); i.focus(); document.execCommand('insertText', false, t); }, 'KISA s2');
    await phone.waitForTimeout(200);
    await submit(phone);
    await phone.waitForTimeout(700);
    const p0 = await view();
    await turnDone(n);
    await quiet(1500);
    const p1 = await view();
    {
      const v = await finish('send-up', { sent: p0, end: p1 });
      calm('scrolled up, his text', v, { runs: 2 });
      ok('scrolled up, his text: the view went to the end with his message on screen', p0.gap <= 80 && !!p0.lastOwn && p0.lastOwn.bottom > 0 && p0.lastOwn.top < p0.ch && /s2/.test(p0.lastOwnText), JSON.stringify(p0));
    }
    await phone.evaluate(() => document.activeElement?.blur?.());

    // ── a photo: the same as a text ──
    console.log(`send-photo ${engine}`);
    await toBottom();
    await scen('drag');
    await drag(600);
    await quiet(800);
    await drain();
    await scen('send-photo');
    // The photo input of the composer ON SCREEN (another chat opened earlier keeps its own mounted).
    await phone.evaluate(() => {
      document.querySelectorAll('[data-sk-photo]').forEach((e) => e.removeAttribute('data-sk-photo'));
      let at = [...document.querySelectorAll('.chat-cmp-input')].find((e) => e.getBoundingClientRect().height > 0) ?? null;
      while (at && !at.querySelector?.('[data-testid="phone-photo-input"]')) at = at.parentElement;
      at?.querySelector('[data-testid="phone-photo-input"]')?.setAttribute('data-sk-photo', '');
    });
    const photoInput = phone.locator('[data-testid="phone-photo-input"][data-sk-photo]');
    if (ok('the phone has a photo button', (await photoInput.count()) > 0)) {
      const rowsBefore = await phone.evaluate(() => window.__skSc().querySelectorAll('.chat-scroll-inner > [data-item-id]').length);
      n = count('turn-end');
      await photoInput.setInputFiles([join(SCRATCH, 'foto.png')]);
      await until(phone, async () => (await phone.locator('.chat-cmp-hl .chat-cmp-hl-img[data-state="ready"]').count()) > 0, 30000);
      await submit(phone);
      await until(phone, async () => (await phone.evaluate(() => window.__skSc().querySelectorAll('.chat-scroll-inner > [data-item-id]').length)) > rowsBefore, 15000);
      await phone.waitForTimeout(700);
      const f0 = await view();
      await shot('7-photo-sent');
      await turnDone(n);
      await quiet(1500);
      const v = await finish('send-photo', { sent: f0 });
      calm('scrolled up, his photo', v, { runs: 2 });
      ok('scrolled up, his photo: the view went to the end with his message on screen', f0.gap <= 80 && !!f0.lastOwn && f0.lastOwn.bottom > 0 && f0.lastOwn.top < f0.ch, JSON.stringify(f0));
    }

    // ── a voice message: the same as a text (Chromium's fake microphone) ──
    if (voiceRig) {
      // Mid-turn, as he does it: the agent is working, he has scrolled up, he holds the microphone.
      console.log(`send-voice ${engine}`);
      await toBottom();
      n = count('turn-end');
      await say('UZUN v1');
      await phone.evaluate(() => document.activeElement?.blur?.());
      await until(phone, async () => reports().some((r) => r.kind === 'turn-start' && r.tag === 'v1'), 20000);
      await scen('drag');
      await drag(600);
      await phone.waitForTimeout(300);
      await drain();
      await scen('send-voice');
      const mic = phone.locator('.chat-cmp-mic:visible').first();
      if (ok('the phone\'s composer has a microphone', await until(phone, async () => (await mic.count()) > 0 && (await mic.isEnabled().catch(() => false)), 15000))) {
        const rowsBefore = await phone.evaluate(() => window.__skSc().querySelectorAll('.chat-scroll-inner > [data-item-id]').length);
        const cdp = await contexts[contexts.length - 1].ctx.newCDPSession(phone);
        await phone.mouse.move(1, 1);
        const mb = await mic.boundingBox();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mb.x + mb.width / 2, y: mb.y + mb.height / 2, id: 1 }] });
        await phone.waitForTimeout(2600);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const sentVoice = await until(phone, async () => (await phone.evaluate(() => window.__skSc().querySelectorAll('.chat-scroll-inner > [data-item-id]').length)) > rowsBefore, 20000);
        // When its words became an item, on the page's clock (the frames' clock).
        const wordsAt = await phone.evaluate(() => Math.round(performance.now()));
        await phone.waitForTimeout(700);
        const g0 = await view();
        await shot('8-voice-sent');
        await until(phone, async () => count('turn-end') > n + 1 || (count('turn-end') > n && !reports().some((r) => r.kind === 'other' && r.t > Date.now() - 4000)), 45000);
        await quiet(2500);
        const v = await finish('send-voice', { sent: g0 });
        ok('his voice message went out', sentVoice, JSON.stringify(g0));
        ok('mid-turn, scrolled up, his voice message: never upward, no flick', v.up === 0 && v.flicks === 0 && v.blinks === 0, JSON.stringify({ runs: v.runs, flicks: v.flicks, blinks: v.blinks }));
        // The turn goes on under it (the follow then stops at the next answer's start, by rule), so
        // only the landing itself is timed: one move, at once.
        ok(`mid-turn, scrolled up, his voice message: the landing is one move of at most ${RUN_MS} ms`, v.runs.length > 0 && v.runs[0].ms <= RUN_MS && Math.abs(v.runs[0].dist) > 200, JSON.stringify(v.runs.slice(0, 2)));
        ok('mid-turn, scrolled up, his voice message: the view went to his message', !!g0.lastOwn && g0.lastOwn.top >= -PX && g0.lastOwn.bottom <= g0.ch + PX && /0:0\d/.test(g0.lastOwnText), JSON.stringify(g0));
        // Its words arriving are the same message, not a second send: one landing in the whole case.
        // (The turn's own end, seconds later, may catch up a long way: that is the follow, not a send.)
        const landings = v.runs.filter((r) => Math.abs(r.dist) > 200 && r.start <= wordsAt + 1000);
        ok('mid-turn, scrolled up, his voice message: its words arriving are no second landing', landings.length === 1, JSON.stringify(landings));
        // His next send after a voice message, scrolled up again: a send like any other (end review
        // r1: a voice bubble that leaves must never swallow the send after it).
        console.log(`send-after-voice ${engine}`);
        await scen('drag');
        await drag(600);
        await phone.waitForTimeout(400);
        await drain();
        await scen('send-after-voice');
        n = count('turn-end');
        await phone.evaluate((t) => { const i = [...document.querySelectorAll('.chat-cmp-input')].find((e) => e.getBoundingClientRect().height > 0); i.focus(); document.execCommand('insertText', false, t); }, 'KISA sv2');
        await phone.waitForTimeout(200);
        await submit(phone);
        await phone.waitForTimeout(700);
        const a0 = await view();
        await turnDone(n);
        await quiet(1500);
        {
          const v2 = await finish('send-after-voice', { sent: a0 });
          ok('after a voice message, scrolled up, his text: never upward, no flick', v2.up === 0 && v2.flicks === 0 && v2.blinks === 0, JSON.stringify({ runs: v2.runs, flicks: v2.flicks, blinks: v2.blinks }));
          ok('after a voice message, scrolled up, his text: the view went to his message', a0.gap <= 80 && !!a0.lastOwn && a0.lastOwn.bottom > 0 && a0.lastOwn.top < a0.ch && /sv2/.test(a0.lastOwnText), JSON.stringify(a0));
        }
        await phone.evaluate(() => document.activeElement?.blur?.());
      }
    } else console.log(`  · [${engine}] voice send skipped (no fake microphone here)`);

    // ── a whole turn at the end: thinking, steps, a long streamed answer, a tool row, the end ──
    console.log(`stream ${engine}`);
    await toBottom();
    await drain();
    await scen('stream');
    n = count('turn-end');
    await say('TUR B');
    await phone.evaluate(() => document.activeElement?.blur?.());
    await until(phone, async () => reports().some((r) => r.kind === 'streaming' && r.tag === 'B'), 30000);
    await phone.waitForTimeout(1500);
    await shot('9-stream-mid');
    await turnDone(n, 90000);
    await quiet(2500);
    const t1 = await view();
    await shot('10-stream-end');
    {
      const v = await finish('stream', { end: t1 });
      ok('a streamed turn: never upward', v.up === 0, JSON.stringify(v.runs.filter((r) => r.dir === 'up')));
      ok('a streamed turn: no flick, no rows gone for a frame', v.flicks === 0 && v.blinks === 0, JSON.stringify({ flicks: v.flicks, blinks: v.blinks }));
      // A stream is one long follow: what counts is that the view never trails the end by more than a few lines.
      ok(`a streamed turn: the view never trails the end by more than ${LAG_PX} px while it follows`, v.lag <= LAG_PX, JSON.stringify({ lag: v.lag, step: v.step }));
    }

    // ── a PLAIN chat (not the Super), the keyboard up and the list barely taller than his message
    //    (iPhone Simulator 13 Dec: a 105 px list; his send rested 68 px short of the end, unpinned,
    //    and the streamed answer was never followed) ──
    console.log(`plain-keys ${engine}`);
    await phone.evaluate(() => document.activeElement?.blur?.());
    await newChat(phone, 'acme-app');
    if (ok('a plain chat opens on the phone', await until(phone, async () => (await chatShown(phone)) && (await field().count()) > 0, 20000))) {
      await quiet(1500);
      // A first turn, so the list is longer than the screen.
      n = count('turn-end');
      await say('UZUN p0');
      await phone.evaluate(() => document.activeElement?.blur?.());
      await turnDone(n, 60000);
      await quiet(1500);
      await toBottom();
      const full = await view();
      await field().tap();
      await phone.waitForTimeout(400);
      // The keys up on a short screen: the list is left about as tall as the Simulator's.
      await phone.setViewportSize({ width: VIEW.width, height: VIEW.height - Math.max(0, (full?.ch ?? 0) - 110) });
      await phone.waitForTimeout(700);
      const keysUp = await view();
      await drain();
      await scen('plain-keys');
      n = count('turn-end');
      await say('UZUN p1');
      await phone.waitForTimeout(250);
      const k0 = await view();
      await shot('11-plain-keys-sent');
      // The keyboard closes, as after a touch Send.
      await phone.evaluate(() => document.activeElement?.blur?.());
      await keyboard(false);
      const k1 = await view();
      await until(phone, async () => reports().some((r) => r.kind === 'streaming' && r.tag === 'p1'), 30000);
      await phone.waitForTimeout(1500);
      await shot('12-plain-stream-mid');
      await turnDone(n, 60000);
      await quiet(2000);
      const k2 = await view();
      {
        const v = await finish('plain-keys', { keysUp, sent: k0, closed: k1, end: k2 });
        console.log(`  · plain-keys ${JSON.stringify({ list: keysUp?.ch, sent: k0 && { gap: k0.gap, pill: k0.pill, own: k0.lastOwn }, closed: k1 && { gap: k1.gap, st: k1.st }, end: k2 && { gap: k2.gap, st: k2.st }, lag: v.lag })}`);
        ok('plain chat, keys up: the list is barely taller than a message', !!keysUp && keysUp.ch > 60 && keysUp.ch <= 160, JSON.stringify(keysUp));
        ok('plain chat, keys up, his text: the view rests at the end', !!k0 && k0.gap <= PX, JSON.stringify(k0));
        ok('plain chat, keys up, his text: no jump button over his own send', !!k0 && k0.pill.length === 0, JSON.stringify(k0?.pill));
        ok('plain chat, keys up, his text: still at the end once the keyboard is gone', !!k1 && k1.gap <= PX, JSON.stringify(k1));
        ok('plain chat, keys up, his text: the streamed answer is followed', !!k1 && !!k2 && k2.st - k1.st > 100, `${k1?.st} -> ${k2?.st}`);
        // TEST BROWSER ONLY (Super's decision, 13 Dec): in Playwright's WebKit build the offset
        // drops once (1019 -> 860 measured) in the frame a streamed tail block is taken out and
        // put back by the markdown patcher: 860 plus the view (554) is the list's end WITHOUT that
        // block, so the engine clamps the offset while the block is out. While the view follows,
        // the pane puts such a pull-back back before it is drawn; once the follow has stopped at
        // the answer's start the view rests and nothing does, by design (a resting view is never
        // rewritten). Real iOS does not do it: the iPhone Simulator bar, flow 5 on this code
        // (tmp/verify/ios-sim/kaydirma-anlik, 13 Dec), shows the stop and then 0 px every frame.
        // Chromium still judges the row.
        okButTestWebKit('plain chat, keys up, his text: never upward, no flick', v.up === 0 && v.flicks === 0 && v.blinks === 0, JSON.stringify({ runs: v.runs, flicks: v.flicks, blinks: v.blinks }),
          'Playwright WebKit clamps the offset while a streamed tail block is swapped, after the follow stopped; the iPhone Simulator (flow 5) shows no upward step');
        ok(`plain chat, keys up, his text: the view never trails the end by more than ${LAG_PX} px while it follows`, v.lag <= LAG_PX, JSON.stringify({ lag: v.lag, step: v.step }));
      }
    }
    result.errors = errors.filter((x) => !/favicon|ERR_CONNECTION|WebSocket|Failed to load resource|status of 403/i.test(x));
    ok('no console errors', result.errors.length === 0, result.errors.join('\n'));
  } catch (err) {
    ok('the run finished', false, String(err?.stack || err));
    result.crash = String(err?.stack || err);
    await phone?.screenshot({ path: join(OUT, 'zz-crash.png') }).catch(() => {});
    await desk.screenshot({ path: join(OUT, 'zz-crash-desk.png') }).catch(() => {});
  } finally {
    writeFileSync(join(OUT, 'raw.json'), `${JSON.stringify(result.cases)}\n`);
    writeFileSync(join(OUT, 'verdicts.json'), `${JSON.stringify(result.verdicts, null, 1)}\n`);
    for (const { ctx } of contexts) await ctx.close().catch(() => {});
    // One recording per phone, named by what it shows.
    for (const { name } of contexts) {
      const dir = join(OUT, 'video', name);
      const f = existsSync(dir) ? readdirSync(dir).find((x) => x.endsWith('.webm')) : null;
      if (f) renameSync(join(dir, f), join(OUT, `${name}.webm`));
    }
    rmSync(join(OUT, 'video'), { recursive: true, force: true });
    await phoneBrowser.close().catch(() => {});
    await deskBrowser.close().catch(() => {});
    srv.kill('SIGTERM');
    spawnSync('pkill', ['-f', join(HOME, '.local', 'bin')]);
    rmSync(SCRATCH, { recursive: true, force: true });
  }
  return result.verdicts;
}

mkdirSync(SHOTS, { recursive: true });
const all = {};
for (const engine of ENGINES) all[engine] = await runOne(engine);
writeFileSync(join(SHOTS, 'summary.json'), `${JSON.stringify(all, null, 1)}\n`);
if (testBrowserOnly.length) console.log(`\n~ ${testBrowserOnly.length} red in the test browser only (not counted, reason at the row):\n  ${testBrowserOnly.join('\n  ')}`);
console.log(`\n${fails.length ? `✗ ${fails.length} failed:\n  ${fails.join('\n  ')}` : '✓ all passed'} — recordings, screenshots and numbers in ${SHOTS}`);
process.exit(fails.length ? 1 : 0);
