#!/usr/bin/env node
/**
 * A question he answered is closed everywhere (owner 23 Dec): one agent's two routines each asked
 * him something. He answers the newer one in its thread on the phone: the home's two rows, the mark on
 * both posts and the mark on the agent's row close, and the Mac says the same. A send that fails says
 * so and the question stays. The real ThreadsInstance over the threads-phone
 * harness (stubbed server that keeps his answers). No build.
 *
 *   node scripts/verify/threads-question.mjs [outDir]
 */
import { join, resolve } from 'node:path';
import { openThreadsPhone, REPO, sleep } from './lib/threadsPhone.mjs';

const app = await openThreadsPhone(process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-threads-question'));
const { check } = app;
try {
  const page = await app.page('view=tab&ask=two&live=1');
  const row = page.locator('[data-testid="threads-dm-member:doc@orchard"]').first();
  await row.waitFor({ timeout: 60_000 });
  check("the agent's row says it needs his yes", /Needs your yes/.test(await row.innerText()));
  const asks = page.locator('[data-testid="threads-ask"]');
  const titles = await asks.allInnerTexts();
  check('both questions wait as rows, the newer first', titles.length === 2 && /1\.8 s faster/.test(titles[0]) && /Fixes are stuck/.test(titles[1]), titles.join(' | '));
  check('…and say whose they are and from where', /^Doc/.test(titles[0]) && /orchard/.test(titles[0]));
  await app.shot(page, 'question-1-open');
  await asks.first().tap();
  const thread = page.locator('[data-testid="threads-thread-panel"]');
  const bar = thread.locator('[data-testid="threads-ask-bar"]');
  await bar.waitFor();
  await sleep(500);

  await page.evaluate(() => { window.__failSay = true; });
  await bar.locator('[data-testid="threads-ask-no"]').tap();
  const kept = thread.locator('[data-testid="pending-voice"]');
  await kept.waitFor();
  check('a failed send says so, the question stays', /didn't send/.test(await kept.innerText()) && await bar.locator('[data-testid="threads-ask-no"]').isEnabled());

  await page.evaluate(() => { window.__failSay = false; });
  await kept.locator('[data-testid="pending-voice-retry"]').tap();
  await bar.waitFor({ state: 'detached' });
  check('Try again sends it and the question closes', await kept.count() === 0);
  await thread.locator('[data-testid="pg-nav-back"]').tap();
  await sleep(600);
  check('both rows left the home', await asks.count() === 0);
  await row.tap();
  const chat = page.locator('[data-testid="threads-chat"]');
  await chat.waitFor();
  await sleep(500);
  const words = await chat.innerText();
  check('the answered post says so', /You answered/.test(words));
  check('the older one is still there and says why it closed', /Fixes are stuck/.test(words) && /Closed by your newer answer/.test(words));
  check('nothing here still says "Needs your yes"', !/Needs your yes/.test(words));
  await app.shot(page, 'question-2-closed');
  await chat.locator('[data-testid="pg-nav-back"]').tap();
  await sleep(500);
  check("the agent's row no longer asks", !/Needs your yes/.test(await row.innerText()));
  const said = await page.evaluate(() => window.__said);
  check('one "No" went, under the newer post', said.length === 1 && said[0].ref === 'orchard:p-night' && said[0].text === 'No', JSON.stringify(said));

  const mac = await app.page('view=mac&ask=two&live=1', { width: 1440, height: 900, touch: false });
  const kinds = () => mac.locator('[data-testid="threads-post-kind"]').allInnerTexts();
  await mac.locator('[data-testid="threads-post-kind"]').first().waitFor();
  check('Mac: both open before', (await kinds()).join() === 'Needs your yes,Needs your yes', (await kinds()).join());
  await mac.evaluate(() => fetch('/api/threads/say', { method: 'POST', body: JSON.stringify({ ref: 'orchard:p-night', text: 'No' }) }));
  await mac.locator('[data-testid="threads-post"]', { hasText: 'Step 4 now holds' }).click();
  await mac.locator('[data-testid="threads-thread-post"]').waitFor();
  const closed = await mac.waitForFunction(() => [...document.querySelectorAll('[data-testid="threads-post-kind"]')].map((e) => e.textContent).join() === 'Closed by your newer answer,You answered', null, { timeout: 8000 }).then(() => true, () => false);
  check('Mac: both closed after the answer', closed, (await kinds()).join());
  // The failed send above is a 500 the page logs itself.
  const real = app.errors.filter((e) => !/status of 500/.test(e));
  check('no console errors', real.length === 0, real.slice(0, 3).join(' | '));
} finally {
  await app.done();
}
