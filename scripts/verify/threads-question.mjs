#!/usr/bin/env node
/**
 * A question he answered is closed everywhere (owner 23 Dec): one agent's two routines each asked
 * him something. He answers the newer one from the phone's card: the card, the mark on both posts
 * and the mark on the agent's row close, the older one is not asked, and the Mac says the same.
 * A send that fails says so and the card stays. The real ThreadsInstance over the threads-phone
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
  const row = page.locator('[data-testid="threads-row-member:doc@orchard"]').first();
  await row.waitFor({ timeout: 60_000 });
  check("the agent's row says it needs his yes", /Needs your yes/.test(await row.innerText()));
  await row.tap();
  const chat = page.locator('[data-testid="threads-chat"]');
  const card = chat.locator('[data-testid="threads-needs-yes"]');
  await card.waitFor();
  check('the card asks the newer question', /1\.8 s faster/.test(await card.innerText()));
  check('…and says whose it is and the day', /Doc · Today/.test(await card.innerText()), await card.locator('[data-testid="threads-yes-who"]').innerText());
  await app.shot(page, 'question-1-open');

  await page.evaluate(() => { window.__failSay = true; });
  await card.locator('[data-testid="threads-yes-no"]').tap();
  await card.locator('[data-testid="threads-yes-error"]').waitFor();
  check('a failed send says so, the question stays', /didn't send/.test(await card.innerText()) && await card.locator('[data-testid="threads-yes-no"]').isEnabled());

  await page.evaluate(() => { window.__failSay = false; });
  await card.locator('[data-testid="threads-yes-no"]').tap();
  await card.locator('[data-testid="threads-yes-ok"]').waitFor();
  check('the card says "No sent"', /No sent/.test(await card.innerText()));
  await card.locator('[data-testid="threads-yes-ok"]').tap();
  await sleep(600);
  check('no older question comes up after OK', await card.count() === 0);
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
