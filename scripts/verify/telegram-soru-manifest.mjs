#!/usr/bin/env node
/**
 * telegram-soru-okunur evidence (plan C9, "the drawing equals what ships").
 *
 *   node scripts/verify/telegram-soru-manifest.mjs <drawings-dir> [<results-dir>]
 *
 * 1. Runs the golden integration cases (tests/integration/telegram-rich-asks.test.ts -t criterion)
 *    with TELEGRAM_SORU_CAPTURE set: the fake Telegram keeps what the phone got (the report PDF's
 *    name, caption and REAL first-screen thumbnail, the album captions, the message HTML, the
 *    keyboard rows) as rapor.json / raporsuz.json.
 * 2. Draws that real output with the drawings' own tg.css (526 CSS px, 2x), saved as
 *    after-real.png / after-real-raporsuz.png beside the approved drawings, and as
 *    result-1.png / result-2.png in <results-dir> when given.
 * 3. Builds the bubble manifest of each approved drawing (sonra.html, sonra-raporsuz.html) and of
 *    the real page: an ordered list of { kind, lines } (document: file stem + caption; album: tile
 *    captions; message: visible lines with the fold CLOSED, i.e. its head and first body line;
 *    keyboard: labels per row), ignoring [data-placeholder] (size, time, thumbnail pixels) and the
 *    drawing's .draft note. Any difference fails (exit 1).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const drawings = resolve(process.argv[2] ?? '');
const results = process.argv[3] ? resolve(process.argv[3]) : null;
if (!process.argv[2] || !existsSync(join(drawings, 'sonra.html'))) {
  console.error('usage: telegram-soru-manifest.mjs <dir with sonra.html, sonra-raporsuz.html, tg.css> [<results-dir>]');
  process.exit(2);
}

// ── 1. the real output, captured by the integration test ─────────────────────────────────────
const capture = mkdtempSync(join(tmpdir(), 'telegram-soru-capture-'));
const run = spawnSync('npx', ['vitest', 'run', 'tests/integration/telegram-rich-asks.test.ts', '-t', 'criterion'], {
  env: { ...process.env, TELEGRAM_SORU_CAPTURE: capture }, encoding: 'utf8',
});
if (run.status !== 0) {
  console.error(`FAIL: the golden integration cases did not pass:\n${(run.stdout + run.stderr).slice(-3000)}`);
  process.exit(1);
}
const read = (n) => JSON.parse(readFileSync(join(capture, `${n}.json`), 'utf8'));
const rapor = read('rapor');
const raporsuz = read('raporsuz');

// ── 2. the real page, in the drawing's look ──────────────────────────────────────────────────
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Telegram HTML (b, i, code, blockquote expandable) into the drawing's bubble markup. */
function messageHtml(tgHtml) {
  return tgHtml
    .replace(/\n?<blockquote expandable>/g, '<div class="quote closed"><span class="chev">⌄</span>')
    .replace(/<\/blockquote>\n?/g, '</div>')
    .replace(/(<div class="quote closed"><span class="chev">⌄<\/span>)<b>Ayrıntı<\/b>\n?/g, '$1<div class="qh">Ayrıntı</div>');
}
function realPage(c) {
  const doc = c.document ? `
  <div class="bubble" style="margin-bottom:6px;width:330px">
    <div style="display:flex;gap:11px;align-items:center">
      ${c.document.thumb ? `<img data-placeholder="thumbnail" src="data:image/jpeg;base64,${c.document.thumb}" style="width:62px;height:62px;border-radius:8px;object-fit:cover;border:1px solid #e4e2ee;flex:none">` : '<div data-placeholder="thumbnail" style="width:62px;height:62px;border-radius:8px;background:#ddd;flex:none"></div>'}
      <div style="min-width:0">
        <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.document.name)}</div>
        <div style="font-size:13px;color:#8e9a85" data-placeholder="size">PDF</div>
      </div>
    </div>
    <p style="margin-top:6px">${esc(c.document.caption ?? '')}</p>
    <div class="meta" data-placeholder="time">şimdi</div>
  </div>` : '';
  const album = c.album.length ? `
  <div style="display:grid;grid-template-columns:${c.album.map(() => '1fr').join(' ')};gap:3px;width:400px;margin-bottom:6px;border-radius:17px;overflow:hidden;box-shadow:0 1px 1px rgba(0,0,0,.12)">
    ${c.album.map((cap) => `<div style="background:#fff;height:150px;position:relative;padding:12px">
      <div data-placeholder="drawing" style="height:100%;border-radius:6px;background:repeating-linear-gradient(45deg,#f6f5fb,#f6f5fb 8px,#eceaf5 8px,#eceaf5 16px)"></div>
      <div style="position:absolute;left:8px;bottom:8px;background:rgba(0,0,0,.55);color:#fff;font:500 11px/1 -apple-system,sans-serif;padding:4px 7px;border-radius:9px">${esc(cap)}</div>
    </div>`).join('')}
  </div>` : '';
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${join(drawings, 'tg.css')}">
<style>.bubble.real { white-space: pre-wrap; } .bubble.real .quote { white-space: pre-wrap; }</style></head>
<body><div class="wrap">${doc}${album}
  <div class="bubble real">${messageHtml(c.message)}<div class="meta" data-placeholder="time">📌 şimdi</div></div>
  <div class="kb">${c.keyboard.map((r) => `<div class="row">${r.map((b) => `<div class="btn">${esc(b)}</div>`).join('')}</div>`).join('')}</div>
</div></body></html>`;
}

// ── 3. the manifest of a page (same reader for the drawing and the real one) ─────────────────
async function manifest(page) {
  return page.evaluate(() => {
    const linesOf = (el) => {
      const c = el.cloneNode(true);
      c.querySelectorAll('[data-placeholder], .chev').forEach((x) => x.remove());
      // Read in place (inside .wrap, so its own white-space rules hold), off screen.
      c.style.position = 'absolute'; c.style.left = '-9999px';
      el.parentElement.appendChild(c);
      // A closed fold shows its head and first body line, nothing more.
      c.querySelectorAll('.quote.closed').forEach((q) => {
        q.classList.remove('closed');
        const shown = q.innerText.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 2);
        const box = document.createElement('div');
        box.style.whiteSpace = 'pre-wrap';
        box.textContent = shown.join('\n');
        q.replaceWith(box);
      });
      const out = c.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
      c.remove();
      return out;
    };
    const wrap = document.querySelector('.wrap');
    return [...wrap.children].filter((el) => !el.classList.contains('draft')).map((el) => {
      if (el.classList.contains('kb')) return { kind: 'keyboard', lines: [...el.querySelectorAll('.row')].map((r) => [...r.querySelectorAll('.btn')].map((b) => b.innerText.trim()).join(' | ')) };
      if (el.classList.contains('bubble') && el.querySelector('[data-placeholder="thumbnail"]')) {
        const l = linesOf(el);
        return { kind: 'document', lines: [l[0].replace(/\.pdf$/i, ''), ...l.slice(1)] };
      }
      if (el.classList.contains('bubble')) return { kind: 'message', lines: linesOf(el) };
      return { kind: 'album', lines: [...el.children].map((t) => t.lastElementChild.innerText.trim()) };
    });
  });
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 526, height: 400 }, deviceScaleFactor: 2 });
let failed = false;
const pairs = [
  { drawing: 'sonra.html', real: rapor, png: 'after-real.png', result: 'result-1.png' },
  { drawing: 'sonra-raporsuz.html', real: raporsuz, png: 'after-real-raporsuz.png', result: 'result-2.png' },
];
const report = [];
for (const p of pairs) {
  await page.goto(`file://${join(drawings, p.drawing)}`);
  const want = await manifest(page);
  const realFile = join(capture, p.png.replace('.png', '.html'));
  writeFileSync(realFile, realPage(p.real));
  await page.goto(`file://${realFile}`);
  await page.waitForTimeout(150);
  const got = await manifest(page);
  await page.screenshot({ path: join(drawings, p.png), fullPage: true });
  if (results) { mkdirSync(results, { recursive: true }); copyFileSync(join(drawings, p.png), join(results, p.result)); }
  const same = JSON.stringify(want) === JSON.stringify(got);
  report.push({ drawing: p.drawing, same, want, got });
  if (!same) {
    failed = true;
    console.log(`MISMATCH ${p.drawing}:`);
    const n = Math.max(want.length, got.length);
    for (let i = 0; i < n; i++) {
      const a = JSON.stringify(want[i]); const b = JSON.stringify(got[i]);
      if (a !== b) console.log(`  bubble ${i}\n    drawing: ${a}\n    real:    ${b}`);
    }
  } else {
    console.log(`OK ${p.drawing} == real (${want.map((b) => `${b.kind}:${b.lines.length}`).join(', ')}) -> ${p.png}`);
  }
}
await browser.close();
writeFileSync(join(drawings, 'manifest-result.json'), JSON.stringify(report, null, 2));
console.log(failed ? 'FAIL: the real message differs from the approved drawing' : 'PASS: C9 manifest equal on both pairs');
process.exit(failed ? 1 : 0);
