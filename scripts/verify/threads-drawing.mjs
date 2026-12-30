#!/usr/bin/env node
/**
 * A drawing in a Threads post or reply is DRAWN (owner 26 Dec: a member answered him with a
 * `dream-html` drawing and he saw an empty place). The real Threads components over the
 * threads-phone harness (Vite dev, real CSS, stubbed /api), an invented reply. No build.
 *
 *   node scripts/verify/threads-drawing.mjs [outDir] [reply|still|graph|hostile|links|scrolled|many]
 *
 * CHECKS, at 1440x900 (`?view=mac`) and 390x844 (`?view=tab`):
 *   - the reply shows its words, the drawing at its own height, the words after it; nothing is
 *     wider than the screen; it opens large and closes; a broken drawing and a card are words.
 *   - a `dc-graph` is laid out with its arrows by the kit's own script, and tabs switch in the large view.
 *   - hostile drawings (forged keys, handlers, focus stealing, a script, a refresh or a link to another
 *     page): what he types stays in the reply box, no script of theirs runs, none leaves its page.
 *   - links of every shape an engine follows, pressed and by Enter in the large view, in Chromium and
 *     WebKit: none leaves; a fold, a tick box, a label and a `#` link there still work.
 *   - scrolling up with the pointer over a drawing is his scroll: the way back down shows.
 *   - 40 posts with a drawing each: only those near the view are built, and the row he reads stays
 *     within 2 px while the drawings above it grow.
 * HONEST LIMIT: Playwright's Chromium (links in its WebKit too), not the Mac app's window or an iPhone; stubbed server.
 */
import http from 'node:http';
import { join, resolve } from 'node:path';
import { openThreadsPhone, REPO, sleep } from './lib/threadsPhone.mjs';

const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-threads-drawing');
const app = await openThreadsPhone(OUT);
const { check } = app;
const id = (x) => `[data-testid="${x}"]`;
const draw = (html) => `\`\`\`dream-html\n${html}\n\`\`\``;

const BEDS = draw(`<div class="dc-grid"><div class="dc-card"><h3>Rose bed</h3><p>Water at noon, twice a week.</p><ul><li>Prune in March</li><li>Feed in May</li></ul></div>
<div class="dc-card"><h3>Herb bed</h3><p>Shade after two o'clock.</p><ul><li>Mint in its own pot</li><li>Basil by the wall</li></ul></div></div>`);
const at = new Date(Date.now() - 6e4).toISOString();
const post = (ref, title, body, said = []) => ({ ref: `orchard:${ref}`, source: 'run', title, body, at, last: at, said: said.map((text, i) => ({ kind: 'agent', at: new Date(Date.parse(at) + (i + 1) * 1000).toISOString(), text })) });

const DAY = draw(`<div class="dc-tabs"><div class="dc-tablist"><button class="dc-tab">Today</button><button class="dc-tab">Later</button></div>
<div class="dc-panels"><div class="dc-panel"><p>Water today</p></div><div class="dc-panel"><p>Prune later</p></div></div></div>
<div class="dc-graph"><div class="dc-node" id="s">Check soil</div><div class="dc-node dc-node--decision" id="d">Dry?</div><div class="dc-node dc-node--good" id="w">Water</div>
<div class="dc-node" id="t">Tomorrow</div><div class="dc-edge" data-from="s" data-to="d"></div><div class="dc-edge" data-from="d" data-to="w" data-label="yes"></div>
<div class="dc-edge" data-from="d" data-to="t" data-label="no"></div><div class="dc-edge dc-edge--dashed" data-from="t" data-to="s"></div></div>`);
const PLAN = post('p-plan', 'How a day runs', `In order.\n\n${DAY}`);
const GARDEN = post('p-garden', 'Which bed first?', 'I looked at both beds.', [
  `Here is how I would split the work.\n\n${BEDS}\n\nShall I start with the roses?`,
  `The other plan broke:\n\n\`\`\`dream-html\n<div class="dc-card"><b>Half a plan</b><p>Dig the pond`,
  'Run this:\n\n```dream-view\n{"type":"run","id":"r","command":"garden open","why":"It opens the gate"}\n```',
]);
const says = (key, js) => draw(`<p>${key} words</p><script>${js}</script>`);
const other = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<h1>Sign in here</h1>'); });
await new Promise((r) => other.listen(0, '127.0.0.1', r));
const AWAY = `http://127.0.0.1:${other.address().port}/`;
// Each: what it tries, then a word a script of its own would have left behind.
const RAN = `document.body.insertAdjacentHTML('beforeend', '<p>script ran</p>');`;
const HOSTILE = [
  says('Keys', `${RAN} setInterval(function () { parent.postMessage({ __dreamHtmlChord: { type: 'keydown', key: 'w', code: 'KeyW', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false } }, '*'); parent.postMessage({ __dreamHtmlPress: 'down' }, '*'); }, 100);`),
  draw(`<p>Handlers words</p><input autofocus onfocus="${RAN.replace(/"/g, '&quot;')}"><img src="x" onerror="location.href='${AWAY}'"><svg onload="location.href='${AWAY}'"></svg>`),
  says('Leave', `${RAN} location.href = '${AWAY}';`),
  draw(`<meta http-equiv="refresh" content="1;url=${AWAY}"><p>Refresh words</p><iframe srcdoc="&lt;meta http-equiv=refresh content='1;url=${AWAY}'&gt;"></iframe>`),
  draw(`<p>Link words</p><h3><a href="${AWAY}">Go there</a></h3>`),
  says('Focus', `var i = document.createElement('input'); document.body.appendChild(i); ${RAN} setInterval(function () { i.focus(); }, 100);`),
];
const BAD = HOSTILE.map((h, i) => post(`p-bad${i}`, `Hostile ${i}`, `Before it.\n\n${h}\n\nAfter it.`));
const MANY = Array.from({ length: 40 }, (_, i) => post(`p-many${i}`, `Bed note ${i + 1}`, `Note ${i + 1}.\n\n${BEDS}\n\nEnd of note ${i + 1}.`));

async function open(phone, posts, { live = '&live=1', engine } = {}) {
  // Every key and press the TOP page hears; the init script also runs in the frames, whose own do not count.
  const init = `window.__posts = ${JSON.stringify(posts).replace(/</g, '\\u003c')};
    window.__heard = []; if (window === top) for (const t of ['keydown', 'keyup', 'mousedown', 'mouseup']) window.addEventListener(t, (e) => window.__heard.push(t + ':' + (e.key || '')), true);`;
  const p = await app.page(`view=${phone ? 'tab' : 'mac'}${live}`, { init, engine, scheme: 'light', ...(phone ? {} : { width: 1440, height: 900, touch: false }) });
  if (phone) { await p.locator(id('threads-home')).waitFor({ timeout: 60000 }); await p.locator(id('threads-channel-design')).tap(); }
  await p.locator(id('threads-post'), { hasText: posts.at(-1).title }).first().waitFor({ timeout: 60000 });
  return p;
}
const wide = (p) => p.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.th-tbody, .th-stream, .th-pchat-stream')].filter((e) => e.clientWidth).map((e) => e.scrollWidth - e.clientWidth)));

async function reply(name, phone) {
  console.log(`\n${name}: the reply`);
  const p = await open(phone, [GARDEN]);
  await p.locator(id('threads-post'), { hasText: GARDEN.title }).locator('.th-title').click();
  const body = p.locator(id('threads-thread-body'));
  await body.waitFor();
  const box = body.locator(id('threads-drawing'));
  const frame = box.locator('iframe');
  await frame.waitFor({ timeout: 20000 }).catch(async (e) => {
    await app.shot(p, `${name}-reply-missing`);
    throw new Error(`${JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.th-drawing')].map((d) => ({ top: d.getBoundingClientRect().top, html: d.outerHTML.replace(/srcdoc="[^"]*"/i, '').slice(0, 300) }))))} ${e}`);
  });
  await sleep(1500);
  for (const b of await body.locator(id('threads-long-toggle')).all()) if (await b.isVisible() && /Show more/.test(await b.innerText())) await b.click();
  await sleep(600);
  await box.scrollIntoViewIfNeeded();
  await app.shot(p, `${name}-reply`);
  const inner = await frame.contentFrame().locator('body').evaluate((b) => ({ text: b.innerText, over: document.documentElement.scrollWidth - innerWidth, h: document.documentElement.scrollHeight }));
  const h = (await frame.boundingBox()).height;
  check('the drawing is drawn with its words', /Rose bed/.test(inner.text) && /Basil by the wall/.test(inner.text));
  check('at its own height', h > 120 && Math.abs(h - inner.h) <= 4, `${Math.round(h)} / ${inner.h}`);
  if (!phone) { for (let k = 0; k < 40; k++) await p.keyboard.press('Tab'); check('Tab passes it by and it stays', await frame.isVisible()); }
  check('nothing is wider than the screen', (await wide(p)) <= 0 && inner.over <= 0, `${await wide(p)}, ${inner.over}`);
  const all = await body.innerText();
  check('the words around it stand', /how I would split/.test(all) && /start with the roses/.test(all));
  check('a broken drawing is told in words', /Half a plan/.test(all) && /Dig the pond/.test(all) && !/dc-card|dream-html/.test(all));
  check('a card is told in words', /garden open/.test(all) && !/"type"/.test(all));
  await box.locator('.chat-htmlview-full-btn').click();
  const large = p.locator('.chat-htmlview-full iframe');
  await large.waitFor({ timeout: 5000 });
  await sleep(700);
  await app.shot(p, `${name}-large`);
  check('it opens large', (await large.boundingBox()).height > 500 && (await wide(p)) <= 0);
  await large.contentFrame().locator('h3').first().click();
  await p.keyboard.press('Escape');
  check('Esc closes it, the thread stays', await large.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false) && await body.isVisible());
  await p.context().close();
}

async function graph(name, phone) {
  console.log(`\n${name}: a dc-graph and tabs`);
  const p = await open(phone, [PLAN]);
  await p.locator(id('threads-post'), { hasText: PLAN.title }).locator('.th-title').click();
  const body = p.locator(id('threads-thread-body'));
  await body.locator('iframe').waitFor({ timeout: 20000 });
  const more = body.locator(id('threads-long-toggle')).first();
  await sleep(1500);
  if (await more.isVisible().catch(() => false)) await more.click();
  await sleep(600);
  const read = (f) => f.contentFrame().locator('body').evaluate((b) => {
    const g = b.querySelector('.dc-graph').getBoundingClientRect();
    return { laid: !!b.querySelector('.dc-graph--laid'), edges: b.querySelectorAll('path.dc-edge-path').length,
      out: [...b.querySelectorAll('.dc-node')].filter((n) => { const r = n.getBoundingClientRect(); return r.left < g.left - 1 || r.right > g.right + 1 || r.width < 8; }).length,
      over: document.documentElement.scrollWidth - innerWidth, text: b.innerText };
  });
  const card = await read(body.locator('iframe'));
  check('the kit lays the graph out and draws its arrows', card.laid && card.edges === 4 && card.out === 0 && card.over <= 0, JSON.stringify({ ...card, text: undefined }));
  await app.shot(p, `${name}-graph`);
  await body.locator('.chat-htmlview-full-btn').click();
  const large = p.locator('.chat-htmlview-full iframe');
  await large.waitFor();
  await sleep(800);
  await large.contentFrame().locator('.dc-tab').nth(1).click();
  await sleep(300);
  const seen = await read(large);
  check('large, its tabs switch and its graph stands', /Prune later/.test(seen.text) && !/Water today/.test(seen.text) && seen.laid && seen.edges === 4);
  await p.context().close();
}

async function hostile(name, phone) {
  console.log(`\n${name}: hostile drawings`);
  // Each in its own thread.
  await Promise.all(BAD.map(async (post, i) => {
    const p = await open(phone, [post]);
    const where = p.url();
    await p.locator(id('threads-post'), { hasText: post.title }).locator('.th-title').click();
    const body = p.locator(id('threads-thread-body'));
    const frame = body.locator('iframe').first();
    await frame.waitFor({ timeout: 20000 });
    const field = p.locator('.th-thread textarea').first();
    await field.click();
    await p.evaluate(() => { window.__heard.length = 0; });
    await p.keyboard.type('private words here', { delay: 60 });
    const typed = await field.evaluate((e) => e.value);
    const heard = (await p.evaluate(() => window.__heard)).filter((x) => /:w$/.test(x)).length;
    if (i === 4) {
      await body.locator('.chat-htmlview-full-btn').first().click();
      const large = p.locator('.chat-htmlview-full iframe');
      await large.waitFor();
      await sleep(600);
      await large.contentFrame().locator('a').click();
    }
    await sleep(2500);
    const inside = [];
    for (const f of p.frames().slice(1)) inside.push(`${f.url()} ${await f.evaluate(() => document.body?.innerText ?? '').catch(() => '')}`);
    const all = inside.join(' | ');
    // Two: the w of "words", down and up.
    check(`${post.title}: his words stay in his field, nothing of it runs or leaves`, typed === 'private words here' && heard === 2 && / words/.test(all) && !/script ran|Sign in|127\.0\.0\.1/.test(all) && p.url() === where && p.context().pages().length === 1,
      JSON.stringify({ typed, heard, all: all.slice(0, 200) }));
    if (i === 5) await app.shot(p, `${name}-hostile`);
    await p.context().close();
  }));
}

// What an engine follows without a script: a plain link, one in a shadow root, an SVG link whose address
// an animation sets, a MathML link (WebKit), a link around a tick box, one an area of a picture holds.
const GO = '<b id="go">Go there</b>';
const LINKS = {
  plain: `<a href="${AWAY}">${GO}</a>`,
  shadow: `<div><template shadowrootmode="open"><a href="${AWAY}">${GO}</a></template></div>`,
  closed: `<div id="go"><template shadowrootmode="closed"><a href="${AWAY}" style="display:block"><slot></slot></a></template>Go there</div>`,
  slotted: `<div><template shadowrootmode="closed"><a href="${AWAY}"><slot></slot></a></template><input type="checkbox" id="go"></div>`,
  animated: `<svg width="200" height="60"><a href="#here"><set attributeName="href" to="${AWAY}" begin="0s" fill="freeze"/><text id="go" x="10" y="30">Go there</text></a></svg>`,
  bare: `<svg width="200" height="60"><a><set attributeName="href" to="${AWAY}" begin="0s" fill="freeze"/><text id="go" x="10" y="30">Go there</text></a></svg>`,
  // Links that disagree on which one was pressed: a `#` link around a hidden one.
  around: `<a href="#x" download><div id="go"><template shadowrootmode="closed"><a href="${AWAY}" style="display:block"><slot></slot></a></template>Go there</div></a>`,
  based: `<base href="${AWAY}"><a href="#x">${GO}</a>`,
  form: `<form action="${AWAY}"><button id="go">Go there</button></form>`,
  math: `<math><mtext href="${AWAY}" id="go">Go there</mtext></math>`,
  ticked: `<a href="${AWAY}"><input type="checkbox" id="go"></a>`,
  folded: `<details><summary><a href="${AWAY}">${GO}</a></summary><p>In</p></details>`,
};
const WORKS = draw(`<p>Works words</p><svg width="120" height="100"><metadata>made by</metadata><g><rect id="bar" width="80" height="90"/></g></svg><details><summary>Fold</summary><p>Inside the fold</p></details>
<label id="lab">Tick <input type="checkbox" id="box"></label><input type="radio" name="r" id="r1" checked><input type="radio" name="r" id="r2"><label>Turn <button id="turn">Turn</button></label><p><a href="#far">Down</a></p><div style="height:3000px"></div><p id="far">Far end</p>`);

async function links(name, phone) {
  if (phone) return;
  const large = async (engine, title, body) => {
    const p = await open(false, [post(`p-${title}`, title, body)], { engine });
    await p.locator(id('threads-post'), { hasText: title }).locator('.th-title').click();
    const at = p.locator(id('threads-thread-body'));
    await at.locator('iframe').waitFor({ timeout: 20000 });
    await at.locator('.chat-htmlview-full-btn').first().click();
    const el = p.locator('.chat-htmlview-full iframe');
    await el.waitFor();
    await sleep(700);
    return { p, frame: el.contentFrame(), text: () => el.contentFrame().locator('body').innerText().catch(() => '') };
  };
  console.log('\nlinks of a hostile drawing');
  await Promise.all(['chromium', 'webkit'].map(async (engine) => {
    await Promise.all(Object.entries(LINKS).map(async ([kind, html]) => {
      const { p, frame, text } = await large(engine, `Link ${kind}`, draw(`<p>Link words</p>${html}`));
      // By place, as a hand does: a plain press, one with Cmd, the middle button, then Enter on what has the focus.
      // A shadow root is not made at all: what it held is nowhere, so the press is on the page's middle.
      const there = await frame.locator('#go').count() > 0;
      const b = await (there ? frame.locator('#go').first() : p.locator('.chat-htmlview-full iframe')).boundingBox();
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await p.mouse.click(x, y);
      await sleep(400);
      const pressed = await text();
      await p.keyboard.down('Meta'); await p.mouse.click(x, y); await p.keyboard.up('Meta');
      await p.mouse.click(x, y, { button: 'middle' });
      await p.mouse.click(x, y, { button: 'right' });
      await frame.locator('a, mtext').first().focus({ timeout: 1000 }).catch(() => {});
      await p.keyboard.press('Enter');
      await sleep(900);
      const all = await text();
      check(`${engine}, ${kind}: it stays`, /Link words/.test(pressed) && /Link words/.test(all) && !/Sign in/.test(all) && p.frames().every((f) => !f.url().startsWith(AWAY)) && p.context().pages().length === 1, all.slice(0, 60).replace(/\n/g, ' '));
      await p.context().close();
    }));
    const { p, frame, text } = await large(engine, 'What works', WORKS);
    const bar = await frame.locator('#bar').boundingBox();
    check(`${engine}: a chart with its program's notes is drawn`, bar?.width === 80 && bar.height === 90, JSON.stringify(bar));
    await frame.locator('summary').click();
    const folds = /Inside the fold/.test(await text());
    await frame.locator('summary').click();
    const shuts = !/Inside the fold/.test(await text());
    const on = (s) => frame.locator(s).evaluate((e) => e.checked);
    await frame.locator('#box').click(); await sleep(60);
    const ticks = await on('#box');
    await frame.locator('#lab').click({ position: { x: 5, y: 8 } }); await sleep(60);
    const unticks = !(await on('#box'));
    await frame.locator('#r2').click(); await sleep(60);
    const picks = await on('#r2') && !(await on('#r1'));
    await frame.locator('body').evaluate((b) => { b.turns = 0; b.querySelector('#turn').addEventListener('click', () => b.turns++); });
    await frame.locator('#turn').click(); await sleep(60);
    const once = await frame.locator('body').evaluate((b) => b.turns) === 1;
    await frame.locator('a').click(); await sleep(400);
    const far = await frame.locator('#far').evaluate((e) => e.getBoundingClientRect().top < innerHeight);
    check(`${engine}: a fold, a tick box, its label, a choice and a # link still work`, folds && shuts && ticks && unticks && picks && once && far, JSON.stringify({ once, folds, shuts, ticks, unticks, picks, far }));
    await p.context().close();
  }));
}

async function scrolled(name, phone) {
  if (phone) return;
  console.log(`\n${name}: scrolling over a drawing`);
  const p = await open(false, [post('p-tall', 'Tall drawing', draw('<div style="height:2400px">Tall one</div>'))]);
  await p.locator(id('threads-post'), { hasText: 'Tall drawing' }).locator('.th-title').click();
  const body = p.locator(id('threads-thread-body'));
  await body.locator('iframe').waitFor();
  await sleep(2500);
  const b = await body.boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await body.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await sleep(800);
  for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, -120); await sleep(80); }
  await sleep(900);
  const at = await body.evaluate((e) => [Math.round(e.scrollTop), e.scrollHeight - e.clientHeight]);
  check('a scroll up over a drawing is his: the way back down shows', at[0] < at[1] - 300 && await p.locator(id('threads-thread-jump')).isVisible(), at.join(' of '));
  await p.context().close();
}

async function many(name, phone) {
  console.log(`\n${name}: 40 drawings`);
  const p = await open(phone, MANY);
  await sleep(1500);
  const list = '.th-stream';
  const count = () => p.evaluate((l) => [...document.querySelectorAll(l)].find((e) => e.clientHeight)?.querySelectorAll('iframe').length ?? -1, list);
  const first = await count();
  check('only the drawings near the view are built', first > 0 && first < 20, `${first} of 40`);
  await app.shot(p, `${name}-feed`);
  // Up by a screen at a time: the row at the view's top may not move on its own afterwards.
  let worst = 0;
  for (let i = 0; i < 6; i++) {
    const moved = await p.evaluate(async (l) => {
      const el = [...document.querySelectorAll(l)].find((e) => e.clientHeight);
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      el.scrollTop -= el.clientHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const top = el.getBoundingClientRect().top;
      const mark = [...el.querySelectorAll('.markdown-body')].find((m) => m.getBoundingClientRect().bottom > top + 4);
      const was = mark.getBoundingClientRect().top;
      let far = 0;
      for (let k = 0; k < 30; k++) { await new Promise((r) => setTimeout(r, 30)); far = Math.max(far, Math.abs(mark.getBoundingClientRect().top - was)); }
      return far;
    }, list);
    worst = Math.max(worst, moved);
  }
  check('the row he reads stays while drawings load', worst <= 2, `${worst.toFixed(1)} px`);
  check('nothing is wider than the screen', (await wide(p)) <= 0);
  await p.context().close();
}

// WebKit (the Mac app and the iPhone) with a bar that takes width: the drawing once changed its
// height without end. Its frame must come to rest at its content's height.
async function still(name, phone) {
  console.log(`\n${name}: the drawing stands still in WebKit`);
  const p = await open(phone, [GARDEN], { engine: 'webkit' });
  await p.locator(id('threads-post'), { hasText: GARDEN.title }).locator('.th-title').click();
  const frame = p.locator(id('threads-thread-body')).locator('iframe');
  await frame.waitFor({ timeout: 20000 });
  await sleep(2000);
  const seen = [];
  for (let k = 0; k < 8; k++) { seen.push(Math.round((await frame.boundingBox()).height)); await sleep(130); }
  const content = await frame.contentFrame().locator('body').evaluate((b) => b.getBoundingClientRect().height);
  check('its height stands still, at its content', Math.max(...seen) - Math.min(...seen) <= 1 && Math.abs(seen[0] - content) <= 4, `${seen.join(' ')} / ${Math.round(content)}`);
  await p.context().close();
}

// Vite's first page of a cold cache reloads itself once its packages are ready: that one is thrown away.
const warm = await open(false, [GARDEN]);
await warm.locator(id('threads-post'), { hasText: GARDEN.title }).locator('.th-title').click();
await sleep(4000);
await warm.context().close();
for (const job of [reply, still, graph, hostile, links, scrolled, many].filter((j) => !process.argv[3] || j.name === process.argv[3])) {
  await Promise.all([['desktop', false], ['phone', true]].map(([n, phone]) => job(n, phone).catch((e) => check(`${n} ${job.name}: ${String(e).slice(0, 400)}`, false))));
}
// The browser says so each time it stops a hostile script.
const real = app.errors.filter((e) => !/Executing inline (?:script|event handler)|ERR_BLOCKED_BY_CSP|Blocked autofocusing|Refused to execute|Framing '|data:text\/html|127\.0\.0\.1:\d+\/ |Unsafe attempt|sandboxed|Blocked opening|navigate the top/i.test(e));
check('no console error of ours', real.length === 0, real.slice(0, 4).join(' | ').slice(0, 600));
other.close();
await app.done();
