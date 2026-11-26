#!/usr/bin/env node
/**
 * soru-karti: the REAL question card (SurveyCard) with its real CSS, in the Super host and the
 * Chat host, at 1280 / 684 / 390 (390 inside the phone surface), light and dark, through the
 * dashboard's own Vite (no app build, no server: `scripts/verify/harness/question-card/`).
 * Checks:
 *   C4  no clipping at rest, on the ACTIVE page of every card: the viewport has no inline height,
 *       does not scroll, the page ends inside it, and the page's last element (own-answer row,
 *       field, or last child) ends above the footer; also after paging (→ → within 200 ms), on a
 *       restored page 2, and after a three-line note;
 *   C3  a click on the question text keeps the composer from taking focus; 1 picks, 3 moves to
 *       the own-answer row typing nothing, ⌘↵ sends;
 *   C2  ⌘↵ twice in one frame writes exactly ONE answer, whose payload equals resolveAnswers;
 *       own text with no pick sends that text;
 *   C5  reply lines: one per run of consecutive group rows, never beside the card, 24 px left of
 *       the text at 1280 / 684 (8 px on the phone), inside the pane;
 *   AA  contrast of the card's words, both themes (composited backgrounds, ::placeholder).
 * Fails on a console error, a page error, sideways overflow or a failed check.
 * HONEST LIMIT: Chromium, not the app's WKWebView; the hosts are reduced to their transcript DOM.
 *
 *   dreamcontext builder heavy -- node scripts/verify/question-card-geometry.mjs [outDir]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer as netServer } from 'node:net';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'question-card');
const OUT = process.argv[2] || join(REPO, 'tmp', 'question-card-geometry');
mkdirSync(OUT, { recursive: true });

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { chromium } = await import('playwright');
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const freePort = () => new Promise((done, fail) => {
  const srv = netServer();
  srv.once('error', fail);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => done(port)); });
});
const port = await freePort();
const server = await createServer({
  configFile: false,
  root: HARNESS,
  logLevel: 'error',
  plugins: [react()],
  define: { __DC_VERSION__: JSON.stringify('0.0.0-harness') },
  resolve: {
    alias: [
      { find: /^react$/, replacement: join(DASH, 'node_modules', 'react') },
      { find: /^react\/(.*)$/, replacement: join(DASH, 'node_modules', 'react', '$1') },
      { find: /^react-dom$/, replacement: join(DASH, 'node_modules', 'react-dom') },
      { find: /^react-dom\/(.*)$/, replacement: join(DASH, 'node_modules', 'react-dom', '$1') },
      { find: /^@tanstack\/react-query$/, replacement: join(DASH, 'node_modules', '@tanstack', 'react-query') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port, strictPort: true, host: '127.0.0.1', fs: { allow: [REPO] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const findings = [];
const shots = [];
const checks = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (name, pass, detail = '') => { checks.push({ name, pass }); if (!pass) findings.push(`check failed: ${name} ${detail}`); };

async function open({ host, theme, width, scene = 'cards', restore = false }) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(`crash: ${String(e).slice(0, 200)}`));
  const qs = new URLSearchParams({ host, theme, scene, ...(width < 600 ? { phone: '1' } : {}), ...(restore ? { restore: '1' } : {}) });
  await page.goto(`${base}?${qs}`, { timeout: 180_000 });
  await page.getByTestId('harness').waitFor({ timeout: 20_000 });
  await page.locator('.chat-surveycard').first().waitFor({ timeout: 10_000 });
  await sleep(400);
  return { ctx, page, errors };
}

/** C4 on the active page of every open card on the page; returns one failure line per breach. */
const clipping = (page) => page.evaluate(() => {
  const out = [];
  for (const wrap of document.querySelectorAll('[data-card-id]')) {
    const id = wrap.getAttribute('data-card-id');
    const card = wrap.querySelector('.chat-surveycard:not([data-state="submitted"])');
    if (!card) continue;
    const vp = card.querySelector('.chat-surveycard-viewport');
    const pg = card.querySelector('.chat-surveycard-page:not([inert])');
    const foot = card.querySelector('.chat-surveycard-foot');
    if (!vp || !pg || !foot) { out.push(`${id}: no viewport/page/foot`); continue; }
    const last = pg.querySelector('.chat-surveycard-own') ?? pg.querySelector('.chat-surveycard-field') ?? pg.lastElementChild;
    const v = vp.getBoundingClientRect();
    const p = pg.getBoundingClientRect();
    const l = last.getBoundingClientRect();
    const f = foot.getBoundingClientRect();
    if (vp.style.height !== '') out.push(`${id}: viewport inline height ${vp.style.height}`);
    if (vp.scrollHeight > vp.clientHeight + 1) out.push(`${id}: viewport scrolls ${vp.scrollHeight} > ${vp.clientHeight}`);
    if (p.bottom > v.bottom + 1) out.push(`${id}: page bottom ${p.bottom.toFixed(1)} > viewport ${v.bottom.toFixed(1)}`);
    if (l.bottom > f.top) out.push(`${id}: last (${last.className.split(' ')[0]}) bottom ${l.bottom.toFixed(1)} > foot ${f.top.toFixed(1)}`);
    // The footer is ONE row (its 32px buttons) at every width, hint drawn or not: a hidden hint
    // that wraps still takes layout and made the 390 footer 100px.
    if (f.height > 40) out.push(`${id}: footer ${f.height.toFixed(0)}px tall (more than one row)`);
    // No WORDS cut off either: no box narrower than its text (an ellipsis, a clipped line) in the
    // head line, the active page or the footer, and no field shorter than what it shows (its
    // text, or while empty its placeholder).
    for (const el of card.querySelectorAll('.chat-surveycard-headline *, .chat-surveycard-page:not([inert]) *, .chat-surveycard-foot *')) {
      if (el.tagName === 'TEXTAREA' || getComputedStyle(el).display === 'inline' || !el.textContent.trim()) continue;
      // A folded description hides its rest ON PURPOSE, behind its "Show more" (checked below).
      if (el.closest('.chat-surveycard-desc[data-folded]')) continue;
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${id}: text cut sideways in .${el.className.split(' ')[0]} (${el.scrollWidth} > ${el.clientWidth})`);
      if (getComputedStyle(el).overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1) out.push(`${id}: text cut below in .${el.className.split(' ')[0]}`);
    }
    for (const ta of pg.querySelectorAll('textarea')) {
      const empty = ta.value === '';
      const h = ta.clientHeight;
      if (empty) ta.value = ta.placeholder;
      const need = ta.scrollHeight;
      if (empty) ta.value = '';
      if (need > h + 1) out.push(`${id}: field shows ${need}px of ${empty ? 'placeholder' : 'text'} in ${h}px`);
    }
  }
  return out;
});
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shot = async (page, name) => { const file = join(OUT, `${name}.png`); await page.screenshot({ path: file, fullPage: true }); shots.push(file); };
const flush = (id, errors) => { for (const e of errors) findings.push(`${id} console: ${e}`); errors.length = 0; };
const card = (page, id) => page.locator(`[data-card-id="${id}"] .chat-surveycard`);

const WIDTHS = [1280, 684, 390];
try {
  // ── C4 at rest, every host × width × theme; restored page 2 too.
  for (const host of ['super', 'chat']) for (const width of WIDTHS) for (const theme of ['dark', 'light']) {
    const id = `${host}-${width}-${theme}`;
    const { ctx, page, errors } = await open({ host, theme, width });
    const bad = await clipping(page);
    ok(`C4 at rest ${id}`, bad.length === 0, bad.join('; '));
    const over = await sideways(page);
    ok(`no sideways overflow ${id}`, over <= 1, `${over}px`);
    // Pick both long options of the long-text card: the note's placeholder names them and wraps.
    const lt = card(page, 'longtext');
    await lt.locator('.chat-surveycard-opt').nth(0).click();
    await lt.locator('.chat-surveycard-opt').nth(1).click();
    await sleep(200);
    const badPick = await clipping(page);
    ok(`C4 after long picks ${id}`, badPick.length === 0, badPick.join('; '));
    await shot(page, `cards-${id}`);
    flush(id, errors);
    await ctx.close();

    const r = await open({ host, theme, width, restore: true });
    const active = await card(r.page, 'pages3').locator('.chat-surveycard-page:not([inert]) .chat-surveycard-title').innerText();
    ok(`restored page 2 is active ${id}`, active.startsWith('Second'), active);
    const badR = await clipping(r.page);
    ok(`C4 restored page 2 ${id}`, badR.length === 0, badR.join('; '));
    flush(`${id}-restore`, r.errors);
    await r.ctx.close();
  }

  // ── Paging: → → within 200 ms lands on page 3; C4 holds after the slide; a 3-line note grows the card.
  for (const host of ['super', 'chat']) for (const width of WIDTHS) {
    const id = `${host}-${width}`;
    const { ctx, page, errors } = await open({ host, theme: 'dark', width });
    const c = card(page, 'pages3');
    await c.locator('.chat-surveycard-page:not([inert]) .chat-surveycard-title').click();
    await page.keyboard.press('ArrowRight');
    await sleep(120);
    await page.keyboard.press('ArrowRight');
    await sleep(900);
    const active = await c.locator('.chat-surveycard-page:not([inert]) .chat-surveycard-title').innerText();
    ok(`→ → in 200ms reaches page 3 ${id}`, active.startsWith('Third'), active);
    let bad = await clipping(page);
    ok(`C4 after paging ${id}`, bad.length === 0, bad.join('; '));
    // Back to page 1, pick, then a three-line note.
    await c.locator('.chat-surveycard-dot').first().click();
    await sleep(900);
    await c.locator('.chat-surveycard-page:not([inert]) .chat-surveycard-title').click();
    await page.keyboard.press('1');
    await c.locator('.chat-surveycard-page:not([inert]) .chat-surveycard-fieldinput').click();
    await page.keyboard.type('line one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('line two');
    await page.keyboard.press('Enter');
    await page.keyboard.type('line three');
    await sleep(300);
    bad = await clipping(page);
    ok(`C4 after a 3-line note ${id}`, bad.length === 0, bad.join('; '));
    await shot(page, `paging-${id}`);
    flush(`paging-${id}`, errors);
    await ctx.close();
  }

  // ── C3 / C2: focus route, keys, exactly one answer, the same payload.
  for (const host of ['super', 'chat']) {
    const { ctx, page, errors } = await open({ host, theme: 'dark', width: 1280, scene: 'keys' });
    await page.getByTestId('composer').focus();
    const c = card(page, 'pr');
    await c.locator('.chat-surveycard-title').click();
    const inCard = await page.evaluate(() => !!document.activeElement?.closest('[data-card-id="pr"]'));
    ok(`${host}: a click on the question text focuses the card, not the composer`, inCard);
    await page.keyboard.press('1');
    const picked = await c.locator('.chat-surveycard-opt.on').count();
    ok(`${host}: 1 picks option 1`, picked === 1, `${picked} on`);
    await page.keyboard.press('3');
    const own = await page.evaluate(() => {
      const a = document.activeElement;
      return { own: !!a?.closest('.chat-surveycard-own'), value: a?.value ?? null };
    });
    ok(`${host}: 3 moves to the own-answer row and types nothing`, own.own && own.value === '', JSON.stringify(own));
    await shot(page, `keys-${host}-picked`);
    // ⌘↵ twice in one frame.
    await page.evaluate(() => {
      const t = document.activeElement;
      for (let i = 0; i < 2; i += 1) t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    });
    await sleep(200);
    const res = await page.evaluate(() => {
      const item = window.__items.pr;
      const s = window.__survey;
      const qs = item.questions;
      const picks = s.togglePick({}, qs[0], qs[0].options[0].label);
      return { calls: window.__calls, expect: { answers: s.resolveAnswers(qs, picks), notes: s.resolveNotes(qs, picks) } };
    });
    ok(`${host}: ⌘↵ twice in one frame sends exactly ONE answer`, res.calls.length === 1, JSON.stringify(res.calls));
    const got = res.calls[0] ?? {};
    ok(`${host}: the payload equals resolveAnswers`, got.kind === 'answerQuestion' && JSON.stringify(got.answers) === JSON.stringify(res.expect.answers) && JSON.stringify(got.notes) === JSON.stringify(res.expect.notes), JSON.stringify({ got, expect: res.expect }));
    const receipt = c.locator('.chat-surveycard-receipt');
    const rh = (await receipt.count()) ? (await receipt.boundingBox()).height : -1;
    ok(`${host}: the receipt is one line`, rh > 0 && rh <= 24, `${rh}px`);
    // Own text, no pick, on the text card.
    const tc = card(page, 'text');
    await tc.locator('.chat-surveycard-title').click();
    const fieldFocused = await page.evaluate(() => document.activeElement?.classList.contains('chat-surveycard-fieldinput') && !!document.activeElement.closest('[data-card-id="text"]'));
    ok(`${host}: a click on a text question focuses its field`, fieldFocused);
    await page.keyboard.type('Roster board');
    await page.keyboard.press('Meta+Enter');
    await sleep(200);
    const res2 = await page.evaluate(() => {
      const qs = window.__items.text.questions;
      const s = window.__survey;
      const picks = s.setText({}, qs[0], 'Roster board');
      return { calls: window.__calls.slice(1), expect: s.resolveAnswers(qs, picks) };
    });
    ok(`${host}: own text with no pick sends that text, once`, res2.calls.length === 1 && JSON.stringify(res2.calls[0].answers) === JSON.stringify(res2.expect), JSON.stringify(res2));
    await shot(page, `keys-${host}-sent`);
    flush(`keys-${host}`, errors);
    await ctx.close();
  }

  // ── C5 reply lines (the Super host draws them).
  for (const width of WIDTHS) {
    const { ctx, page, errors } = await open({ host: 'super', theme: 'dark', width, scene: 'reply' });
    await sleep(300);
    const m = await page.evaluate(() => {
      const lines = [...document.querySelectorAll('.chat-reply-line')].map((l) => l.getBoundingClientRect());
      const text = document.querySelector('[data-testid="row"] p').getBoundingClientRect();
      const cardBox = document.querySelector('[data-card-id="pr"]').getBoundingClientRect();
      const pane = document.querySelector('.chat-pane').getBoundingClientRect();
      return { lines: lines.map((l) => ({ left: l.left, top: l.top, bottom: l.bottom })), textLeft: text.left, card: { top: cardBox.top, bottom: cardBox.bottom }, paneLeft: pane.left };
    });
    const gap = width < 600 ? 8 : 24;
    ok(`reply ${width}: two lines, split by the card`, m.lines.length === 2, JSON.stringify(m.lines));
    ok(`reply ${width}: no line beside the card`, m.lines.every((l) => l.bottom <= m.card.top + 0.5 || l.top >= m.card.bottom - 0.5), JSON.stringify(m));
    ok(`reply ${width}: line ${gap}px left of the text`, m.lines.every((l) => Math.abs(m.textLeft - l.left - gap) <= 1), JSON.stringify(m));
    ok(`reply ${width}: line inside the pane`, m.lines.every((l) => l.left >= m.paneLeft), JSON.stringify(m));
    await shot(page, `reply-${width}`);
    flush(`reply-${width}`, errors);
    await ctx.close();
  }

  // ── The key hint never draws over the buttons: a sweep of the widths between the phone and
  // the pane, with the card FOCUSED (the hint visible), on a one-page and a paged card.
  for (const host of ['super', 'chat']) for (const width of [560, 600, 640, 680, 720, 760, 820]) {
    const id = `hint-${host}-${width}`;
    const { ctx, page, errors } = await open({ host, theme: 'dark', width });
    for (const cid of ['pr', 'pages3', 'long4']) {
      await card(page, cid).locator('.chat-surveycard-page:not([inert]) .chat-surveycard-title').click();
      await sleep(80);
      const m = await card(page, cid).evaluate((el) => {
        const hint = el.querySelector('.chat-surveycard-hint');
        const shown = !!hint && getComputedStyle(hint).display !== 'none' && getComputedStyle(hint).visibility === 'visible';
        const acts = el.querySelector('.chat-surveycard-actions')?.getBoundingClientRect();
        const h = hint?.getBoundingClientRect();
        const lead = el.querySelector('.chat-surveycard-footlead')?.getBoundingClientRect();
        return { shown, hintRight: h?.right ?? 0, leadRight: lead?.right ?? 0, actsLeft: acts?.left ?? 0, foot: el.querySelector('.chat-surveycard-foot').getBoundingClientRect().height, cardW: el.clientWidth };
      });
      ok(`${id} ${cid}: the hint stays left of the buttons, the footer one row`, (!m.shown || (m.hintRight <= m.leadRight + 0.5 && m.hintRight <= m.actsLeft)) && m.foot <= 40, JSON.stringify(m));
    }
    flush(id, errors);
    await ctx.close();
  }

  // ── The description reads as light markdown and a long one folds (owner 2026-11-26).
  for (const width of WIDTHS) for (const theme of ['dark', 'light']) {
    const id = `desc-${width}-${theme}`;
    const { ctx, page, errors } = await open({ host: 'super', theme, width });
    const w = card(page, 'wall');
    const d = await w.locator('.chat-surveycard-desc').evaluate((el) => ({
      first: el.firstElementChild?.tagName ?? '',
      firstText: el.firstElementChild?.textContent ?? '',
      lis: el.querySelectorAll(':scope > ul > li').length,
      marker: getComputedStyle(el.querySelector('li') ?? el).listStyleType,
      last: el.lastElementChild?.tagName ?? '',
      folded: el.hasAttribute('data-folded'),
      h: el.getBoundingClientRect().height,
      full: el.scrollHeight,
      line: parseFloat(getComputedStyle(el).lineHeight),
      code: !!el.querySelector('code'),
      strong: !!el.querySelector('strong'),
    }));
    ok(`${id}: a sentence, then a real 6-item list, then a closing paragraph`, d.first === 'P' && d.firstText.startsWith('Sorun:') && d.lis === 6 && d.marker === "disc" && d.last === "P" && d.code && d.strong, JSON.stringify(d));
    ok(`${id}: folded to three lines`, d.folded && d.h <= d.line * 3 + 1 && d.full > d.h, JSON.stringify(d));
    const more = w.locator('.chat-surveycard-descmore');
    ok(`${id}: a Show more button`, (await more.count()) === 1 && (await more.innerText()).trim().length > 0);
    // The short description of the PR card never folds.
    const prFolded = await card(page, 'pr').locator('.chat-surveycard-desc').evaluate((el) => el.hasAttribute('data-folded'));
    ok(`${id}: a short description is not folded`, !prFolded && (await card(page, 'pr').locator('.chat-surveycard-descmore').count()) === 0);
    await w.scrollIntoViewIfNeeded();
    await shot(page, `${id}-folded`);
    await more.click();
    await sleep(200);
    const open2 = await w.locator('.chat-surveycard-desc').evaluate((el) => ({ folded: el.hasAttribute('data-folded'), h: el.getBoundingClientRect().height, full: el.scrollHeight }));
    ok(`${id}: Show more opens it whole`, !open2.folded && open2.full <= open2.h + 1, JSON.stringify(open2));
    const bad = await clipping(page);
    ok(`C4 with the description open ${id}`, bad.length === 0, bad.join('; '));
    await shot(page, `${id}-open`);
    flush(id, errors);
    await ctx.close();
  }

  // ── Contrast AA, both themes, on the card's words.
  for (const theme of ['dark', 'light']) {
    const { ctx, page, errors } = await open({ host: 'super', theme, width: 1280 });
    await card(page, 'pr').locator('.chat-surveycard-title').click();   // hints show on focus
    const rows = await page.evaluate(() => {
      const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const rgba = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = '#000'; cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
      const bgOf = (el) => {
        const layers = [];
        for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
        let acc = [255, 255, 255, 1];
        for (let i = layers.length - 1; i >= 0; i -= 1) acc = over(layers[i], acc);
        return acc;
      };
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const sel = {
        who: '[data-card-id="pr"] .chat-surveycard-who', about: '[data-card-id="pr"] .chat-surveycard-about',
        question: '[data-card-id="pr"] .chat-surveycard-title', why: '[data-card-id="pr"] .chat-surveycard-desc',
        option: '[data-card-id="pr"] .chat-surveycard-opt-title', optionDesc: '[data-card-id="pr"] .chat-surveycard-opt-desc',
        key: '[data-card-id="pr"] .chat-surveycard-opt .chat-surveycard-key', keyMulti: '[data-card-id="multi"] .chat-surveycard-key.multi',
        hint: '[data-card-id="pr"] .chat-surveycard-hint', member: '[data-card-id="member"] .chat-surveycard-who',
        showMore: '[data-card-id="wall"] .chat-surveycard-descmore', descCode: '[data-card-id="wall"] .chat-surveycard-desc code',
      };
      const out = [];
      for (const [name, s] of Object.entries(sel)) {
        const el = document.querySelector(s);
        if (!el) { out.push({ name, missing: true }); continue; }
        const bg = bgOf(el);
        out.push({ name, ratio: ratio(over(rgba(getComputedStyle(el).color), bg), bg) });
      }
      const ta = document.querySelector('[data-card-id="pr"] .chat-surveycard-own .chat-surveycard-fieldinput');
      if (!ta) out.push({ name: 'placeholder', missing: true });
      else { const bg = bgOf(ta); out.push({ name: 'placeholder', ratio: ratio(over(rgba(getComputedStyle(ta, '::placeholder').color), bg), bg) }); }
      return out;
    });
    for (const r of rows) ok(`AA ${theme} ${r.name}`, !r.missing && r.ratio >= 4.5, r.missing ? 'missing' : r.ratio.toFixed(2));
    flush(`contrast-${theme}`, errors);
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}

writeFileSync(join(OUT, 'report.json'), `${JSON.stringify({ findings, checks, shots }, null, 1)}\n`);
for (const c of checks) process.stdout.write(`${c.pass ? 'PASS' : 'FAIL'}: ${c.name}\n`);
for (const f of findings) process.stdout.write(`FINDING: ${f}\n`);
process.stdout.write(`${checks.filter((c) => c.pass).length}/${checks.length} checks, ${shots.length} screenshots in ${OUT}\n${findings.length === 0 ? 'CLEAN' : `${findings.length} finding(s)`}\n`);
process.exit(findings.length === 0 ? 0 : 1);
