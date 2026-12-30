#!/usr/bin/env node
/**
 * A long reply is kept whole, so its drawing is drawn; a reply an older version cut says the rest was
 * not kept (owner, 26 Dec: he saw "Drawing, in words:" and half a word). The real Threads components
 * over the threads-phone harness, in WebKit (the engine of the Mac window and the iPhone). No build.
 *
 *   node scripts/verify/threads-whole-text.mjs [outDir] [looks.json] [before|after|old]
 *
 * looks.json: `{ after: FeedPost[], old: FeedPost[] }`, rows of the real feed; without it an invented reply.
 * CHECKS, at 1440x900 and 390x844: whole: the drawing and the last words stand, no cut line; cut: the
 * line, no half word, no raw HTML; nothing wider than the screen. `before-*` is the cut row without its
 * mark: what a version before the fix drew.
 * HONEST LIMIT: Playwright's WebKit and a stubbed server, not the Mac app's own window or an iPhone.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openThreadsPhone, REPO, sleep } from './lib/threadsPhone.mjs';

const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-threads-whole-text');
const app = await openThreadsPhone(OUT);
const { check } = app;
const id = (x) => `[data-testid="${x}"]`;

function invented() {
  const card = (n) => `<div class="dc-card"><h3>Bed ${n}</h3><p>Water at noon, twice a week, then İzle the leaves for a day.</p></div>`;
  const whole = `Two beds first.\n\n\`\`\`dream-html\n<div class="dc-grid">${Array.from({ length: 60 }, (_, i) => card(i + 1)).join('\n')}</div>\n\`\`\`\n\nThe last words stand.`;
  const at = new Date(Date.now() - 6e4).toISOString();
  const one = (said) => [{ ref: 'orchard:p-whole', source: 'run', title: 'Garden plan', body: 'The plan is ready.', at, last: at, said: [{ kind: 'agent', at, ...said }] }];
  return { after: one({ text: whole }), old: one({ text: whole.slice(0, 2000), cut: true }) };
}
const given = process.argv[3] ? JSON.parse(readFileSync(resolve(process.argv[3]), 'utf8')) : invented();
// Only what was said: the channel and the rest are the harness's own sample post's.
const row = ({ ref, source, project, author, title, body, cut, at, last, said }) => ({ ref, source, ...(project ? { project } : {}), ...(author ? { author } : {}), title, body, at, last, said, ...(cut ? { cut } : {}) });
const looks = { after: given.after.map(row), old: given.old.map(row) };
const unmarked = looks.old.map((p) => ({ ...p, said: p.said.map(({ cut: _cut, ...s }) => s) }));

async function look(kind, posts, phone) {
  const name = `${kind}-${phone ? 390 : 1440}`;
  const init = `window.__posts = ${JSON.stringify(posts).replace(/</g, '\\u003c')};`;
  const p = await app.page(`view=${phone ? 'tab' : 'mac'}&live=1`, { init, engine: 'webkit', scheme: 'light', ...(phone ? {} : { width: 1440, height: 900, touch: false }) });
  if (phone) { await p.locator(id('threads-home')).waitFor({ timeout: 60000 }); await p.locator(id('threads-channel-design')).tap(); }
  const title = p.locator(id('threads-post'), { hasText: posts[0].title }).first().locator('.th-title');
  await title.waitFor({ timeout: 60000 });
  await title.click();
  const body = p.locator(id('threads-thread-body'));
  await body.waitFor();
  await sleep(1500);
  for (const b of await body.locator(id('threads-long-toggle')).all()) if (await b.isVisible() && /Show more/.test(await b.innerText())) await b.click();
  await sleep(1200);
  const text = await body.innerText();
  const frame = body.locator('iframe').first();
  const line = body.locator(id('threads-cut'));
  if (kind === 'after') {
    const said = posts[0].said[0].text;
    const last = said.trim().split('\n').at(-1).replace(/[*_`]/g, '').slice(-25);
    check(`${name}: the drawing is drawn`, await frame.count() > 0 && (await frame.boundingBox()).height > 120);
    check(`${name}: its last words stand`, text.replace(/\s+/g, ' ').includes(last.trim()));
    check(`${name}: no cut line`, await line.count() === 0);
    await frame.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  } else {
    if (kind === 'old') {
      const half = posts[0].said[0].text.split(/[\s>]/).at(-1);
      check(`${name}: it says the rest was not kept`, await line.count() === 1 && /was not kept/.test(await line.innerText()));
      check(`${name}: no half word, no raw HTML`, !(half && text.trimEnd().split('\n').some((l) => l.trim().endsWith(` ${half}`) || l.trim() === half)) && !/<div|dream-html/.test(text), half);
      await line.scrollIntoViewIfNeeded();
    } else await body.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  }
  await sleep(700);
  check(`${name}: nothing is wider than the screen`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await app.shot(p, name);
  await p.context().close();
}

// Vite's first page of a cold cache reloads itself once its packages are ready: that one is thrown away.
const warm = await app.page('view=mac&live=1', { engine: 'webkit', width: 1440, height: 900, touch: false });
await warm.locator(id('threads-post')).first().waitFor({ timeout: 90000 }).catch(() => {});
await sleep(3000);
await warm.context().close();
for (const [kind, posts] of [['before', unmarked], ['after', looks.after], ['old', looks.old]].filter(([k]) => !process.argv[4] || k === process.argv[4])) {
  await Promise.all([false, true].map((phone) => look(kind, posts, phone).catch((e) => check(`${kind} ${phone ? 390 : 1440}: ${String(e).slice(0, 400)}`, false))));
}
const real = app.errors.filter((e) => !/Executing inline|ERR_BLOCKED_BY_CSP|Refused to execute|Blocked autofocusing|Content Security Policy|sandboxed/i.test(e));
check('no console error of ours', real.length === 0, real.slice(0, 4).join(' | ').slice(0, 600));
await app.done();
