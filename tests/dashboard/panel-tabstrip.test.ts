/**
 * The right panel's tab strip, Chrome's way (owner 3 Dec, option A): each tab is its own box with
 * its kind's glyph at the left, the waiting/new dot on that glyph's corner, and a job's chat says
 * "Read only. Talk to Claude" in a thin line ABOVE the body, never in its tab. On the Super page
 * the stage draws the card, so planPage moves the body down by that line's height.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import type { StageItem } from '../../dashboard/src/components/sleepy/super/superLayout.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { PagePanelView } = await import('../../dashboard/src/components/sleepy/super/PagePanelView.js');
const { PAGE, planPage } = await import('../../dashboard/src/components/sleepy/super/superPage.js');

const noop = () => {};
const S = { width: 1440, height: 900 };
const item = (id: string, kind: string): StageItem => ({ id, kind, place: 'float', shape: 'square' } as StageItem);

describe('planPage: the read-only line above a job\'s chat', () => {
  const items = [item('job', 'chat'), item('pic', 'image')];
  it('a chat shown: a band under the tab row, the card starts below it', () => {
    const p = planPage(items, { mode: 'present', cards: [] }, S, { tabs: { cards: ['job', 'pic'], show: ['job'] } });
    expect(p.page.band).toEqual({ x: p.page.rect.x, y: PAGE.TABS, width: p.page.rect.width, height: PAGE.BAND });
    expect(p.cards.job.rect.y).toBe(PAGE.TABS + PAGE.BAND);
  });
  it('another kind, Today, or the Browser tab: no band, the body right under the tabs', () => {
    const pic = planPage(items, { mode: 'present', cards: [] }, S, { tabs: { cards: ['job', 'pic'], show: ['pic'] } });
    expect(pic.page.band).toBeUndefined();
    expect(planPage(items, { mode: 'present', cards: [] }, S, { tabs: { cards: ['job'], show: [] } }).page.band).toBeUndefined();
    expect(planPage(items, { mode: 'present', cards: [] }, S, { tabs: { cards: ['job'], show: ['job'] }, browser: true }).page.band).toBeUndefined();
  });
});

describe('PagePanelView: glyph slot and the band', () => {
  const tab = { key: 'j:job', kind: 'job', cards: ['job'], queued: 'q1' };
  const view = (readOnly: boolean, band: boolean) => renderToStaticMarkup(createElement(PagePanelView, {
    panel: {
      rect: { x: 700, y: 0, width: 740, height: 900 }, tabs: { x: 700, y: 0, width: 740, height: 48 },
      ...(band ? { band: { x: 700, y: 48, width: 740, height: 32 } } : {}), ids: ['job'], open: 'job', switch: false,
    },
    jobs: [], waiting: 2, tabs: { tabs: [tab], active: tab, pick: noop, close: noop, reopen: noop, canReopen: false },
    nameOf: () => '#524 test: an Edit-level guest adds pictures', glyphOf: () => '◆', side: 'chat', onSide: noop,
    today: null, todayLabel: 'Today', head: { readOnly, ask: noop, menu: [] },
    pageWidth: 1440, onWant: noop, detached: [], onBringBack: noop,
  } as never));

  it('a read-only chat: the note is a band outside the tab row, the aside holds it', () => {
    const html = view(true, true);
    const row = html.slice(html.indexOf('data-testid="super-page-tabs"'), html.indexOf('super-page-tabs-end'));
    expect(row).not.toContain('super-panel-tab-readonly');
    expect(html).toMatch(/class="super-page-band"[^>]*data-testid="super-panel-tab-readonly"/);
    expect(html).toContain('super.focus.readOnly');
    expect(html).toMatch(/height:80px/);
  });
  it('not read-only: no band', () => {
    expect(view(false, false)).not.toContain('super-panel-tab-readonly');
  });
  it('the kind glyph sits at the left of the name, the dot on its corner, Today in its own box', () => {
    const html = view(false, false);
    const card = html.slice(html.indexOf('data-testid="super-page-tab"'));
    expect(card.indexOf('super-page-tab-ico')).toBeLessThan(card.indexOf('super-page-tab-name'));
    expect(card).toMatch(/super-page-tab-ico[^"]*"><span class="super-page-tab-kind"[^>]*>◆<\/span><span class="super-page-tab-dot"/);
    expect(html).toMatch(/class="super-page-tabwrap"[^>]*data-today="true"/);
    expect(html).toMatch(/super-page-tab-today[\s\S]*?super-page-tab-ico[\s\S]*?super-page-tab-dot/);
  });
});
