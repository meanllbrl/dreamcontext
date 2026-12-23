/** Studio review, real comment API and a captured Super event, in a scratch project. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';
import { initSystem, createFlow } from '../../src/lib/whiteboards/design-roles.js';
import { mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import { upsertMaster, placeUses } from '../../src/lib/whiteboards/design-ops.js';
import { designWithLibraries } from '../../src/lib/whiteboards/design-libraries.js';

const app = await openApp({ suite: 'studio-flow-review', ownerKey: true });
try {
  const root = join(app.proj, '_dream_context');
  const sys = await initSystem(root, {});
  const { slug } = await createFlow(root, 'Checkout');
  const names = ['Cart','Delivery','Payment','Confirm','Receipt'];
  await mutateWhiteboard(root, slug, b => {
    names.forEach((title,i) => {
      const name = title.toLowerCase();
      upsertMaster(b,{ name, level:'screen', size:[390,844], screens:{'*':{group:'Checkout',step:i+1,title}} },
        '<main style="background:var(--bg);color:var(--text);padding:24px;font:var(--text-body);min-height:100%"><h1>'+title+'</h1><dc-use master="'+sys.slug+'/button" label="Continue"></dc-use></main>');
      placeUses(b, {master:name, themes:['light','dark'], states:[[]], props:{}, drawn:designWithLibraries(root,b,slug)});
    });
  });
  await app.look('/?vault=proj&page=design', async (page,w) => {
    page.setDefaultTimeout(12000);
    const phone = w.name === 'phone';
    const id = (s:string) => page.getByTestId(s);
    try {
      await page.locator('[data-testid^="std-design-"]').first().click();
      await id('dsn-review').waitFor();
      assert.equal(await page.locator('.dsn-page .std-tile[data-kind="screen"]').count(), 0);
      assert.equal(await id('dsn-flow-tab-screens').locator('optgroup option').count(), 5);
      assert(await id('dsn-flow-tab-parts').isEnabled());
      assert(await id('dsn-flow-theme').isEnabled());
      await id('dsn-flow-tab-screens').selectOption('payment');
      await page.locator('[data-screen="payment"][data-selected]').waitFor();
      const width = async () => id('dsn-device').locator('.dsn-device-screen').evaluate(el => el.clientWidth);
      const normal = await width();
      await id('dsn-review-zoom').selectOption('50');
      assert(Math.abs((await width()) * 2 - normal) <= 2);
      await id('dsn-review-zoom').selectOption('100');
      await id('dsn-flow-tab-screens').selectOption('cart');
      await page.locator('[data-screen="cart"][data-selected]').waitFor();
      const folded = async () => phone
        ? (await id('dsn-sheet-toggle').getAttribute('aria-expanded')) === 'false'
        : !(await id('dsn-comments').isVisible());
      assert(await folded(), 'review should start folded even with existing threads');
      await id('dsn-comment').click();
      // On a phone the list stays folded, so the screen can be clicked.
      if (phone) assert(await folded());
      const strip = id('dsn-review');
      assert(await strip.evaluate(el => el.scrollWidth > el.clientWidth));
      const pin = async (text:string) => {
        await id('dsn-device').locator('iframe').waitFor();
        await id('dsn-overlay').click({position:{x:60,y:110}});
        await id('std-composer').locator('textarea').fill(text);
        await id('std-composer').locator('textarea').press('Enter');
        await page.locator('.dsn-thread',{hasText:text}).waitFor({state:'attached'});
      };
      const first = phone ? 'Show the total before checkout' : 'Keep the coupon field visible';
      const second = phone ? 'Make the order number easy to copy' : 'Offer a PDF receipt';
      if (!phone) {
        // One unsent comment per flow: it waits while the mode is off and follows him to another screen.
        const input = id('std-composer').locator('textarea');
        await id('dsn-overlay').click({position:{x:60,y:110}});
        await input.fill('Draft on Cart');
        await id('std-fold-side').click();
        assert(await folded());
        assert.equal(await id('dsn-comment').getAttribute('aria-pressed'), 'false');
        assert.equal(await input.count(), 0);
        await page.keyboard.press('c');
        assert.equal(await input.inputValue(), 'Draft on Cart');
        await page.locator('[data-screen="delivery"] .dsn-review-name').click();
        await page.waitForTimeout(500);
        await id('dsn-overlay').click({position:{x:60,y:110}});
        assert.equal(await input.inputValue(),'Draft on Cart');
        await page.locator('[data-screen="cart"] .dsn-review-name').click();
        await page.waitForTimeout(500);
        await input.fill('');
      }
      await pin(first);
      await strip.evaluate(el => {el.scrollLeft = el.scrollWidth});
      await page.waitForFunction(()=>document.querySelector('.dsn-review-screen[data-selected]')?.getAttribute('data-screen') === 'receipt');
      await pin(second);
      if (phone) await id('dsn-sheet-toggle').click();
      await page.locator('.dsn-thread',{hasText:first}).click();
      await page.locator('[data-screen="cart"][data-selected] .dsn-pin[data-focus]').waitFor();
      if (!phone) await id('std-fold-side').click();
      assert(await folded());
      assert.equal(await id('dsn-comment').locator('.dsn-btn-n').textContent(), phone ? '2' : '4');
      await page.locator('[data-screen="cart"] .dsn-pin[data-focus]').click();
      await id('std-thread-pop').waitFor();
      await page.keyboard.press('Escape');
      await id('std-thread-pop').waitFor({state:'detached'});
      await id(phone ? 'dsn-sheet-toggle' : 'std-fold-side').click();
      await page.locator('.dsn-thread[data-focus]', {hasText:first}).waitFor();
      assert.equal(await page.locator('.dsn-thread').count(),phone ? 2 : 4);
      await page.screenshot({path:join(process.cwd(),'tmp','review-'+w.name+'.png')});
      await id('dsn-send-comments').click();
      const sent=await page.evaluate(()=>window.__reviewMessages);
      assert.equal(sent.length,1);
      assert.equal(sent[0].match(/ids=([^ ]+)/)[1].split(',').length,phone ? 2 : 4);
      console.log('Review',w.name,sent[0]);
      await id('dsn-send-comments-status').waitFor();
      assert.equal(await id('dsn-send-comments').count(),0);
      if(phone) await id('dsn-sheet-toggle').click();
      else await id('dsn-comment').click();
      await id('dsn-present').click();
      await page.locator('.dsn-stage[data-mode="proto"]').waitFor();
      assert.equal(await strip.count(),0);
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(()=>document.querySelector('.dsn-step-pill b')?.textContent==='2');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await strip.waitFor();
      assert.equal(await page.locator('[data-selected]').filter({has:page.locator('.dsn-review-name')}).getAttribute('data-screen'),'delivery');
      await page.keyboard.press('Escape');
      await page.locator('[data-testid^="std-design-"]').first().waitFor();
    } catch (e) { app.findings.push(w.name+' '+String(e)); }
  },{name:'flow',init:(w)=>`if (window === window.top) localStorage.setItem('dreamcontext-theme', '${w.name === 'phone'?'dark':'light'}');window.__reviewMessages=[];
    const dispatch=EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent=function(e){
      if(e.type==='dreamcontext-super-page-send'){window.__reviewMessages.push(e.detail.text);e.detail.accepted=true;return true}
      return dispatch.call(this,e)
    }`});
} catch (e) { app.findings.push(String(e)); }
process.exit(await app.finish());

