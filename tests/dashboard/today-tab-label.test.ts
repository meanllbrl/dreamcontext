/**
 * The Today tab names the day shown (task super-sag-panel W2, D1): a picked past day renames the
 * panel's Today tab and the 390 switch's Today button, "+" is gone while it shows, and "Back to
 * today" brings "Today" back.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => (key === 'super.today.title' ? 'Today' : key) }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { PagePanelView } = await import('../../dashboard/src/components/sleepy/super/PagePanelView.js');
const { TodayTabActions, agendaDayName, todayTabLabel } = await import('../../dashboard/src/components/sleepy/super/TodayTabActions.js');
const { localDay } = await import('../../dashboard/src/components/sleepy/super/agendaGroups.js');

const noop = () => {};
const today = localDay(Date.now());
const past = '2026-11-25';
const name = (d: string) => agendaDayName('en', d);
const ctl = (picked: string | null) => ({ picked, searchOpen: false, query: '', adding: false, onPick: noop, onSearch: noop, onQuery: noop, onAdding: noop });
const view = (picked: string | null, phone: boolean) => renderToStaticMarkup(createElement(PagePanelView, {
  panel: phone
    ? { rect: { x: 0, y: 52, width: 390, height: 748 }, tabs: { x: 0, y: 52, width: 390, height: 48 }, ids: [], open: null, switch: true }
    : { rect: { x: 1080, y: 0, width: 360, height: 800 }, tabs: { x: 1080, y: 0, width: 360, height: 48 }, ids: [], open: null, switch: false },
  jobs: [], waiting: 0,
  tabs: { tabs: [], active: null, pick: noop, close: noop, reopen: noop, canReopen: false },
  nameOf: () => '', side: 'panel', onSide: noop, today: null,
  todayLabel: todayTabLabel('Today', picked, today, name),
  todayActions: createElement(TodayTabActions, { ctl: ctl(picked), canAdd: true, loadDays: async () => [], fmtDay: name }),
  pageWidth: phone ? 390 : 1440, onWant: noop, detached: [], onBringBack: noop,
} as never));
const todayTab = (html: string) => html.match(/data-testid="super-page-tab-today"[^>]*>(.*?)<\/button>/)?.[1] ?? '';
const switchBtn = (html: string) => html.match(/data-testid="super-page-switch-today"[^>]*>(.*?)<\/button>/)?.[1] ?? '';

describe('the Today tab names the day shown', () => {
  it('a picked past day renames the tab and hides +', () => {
    const html = view(past, false);
    expect(todayTab(html)).toContain(name(past));
    expect(todayTab(html)).not.toContain('>Today<');
    expect(html).not.toContain('data-testid="super-agenda-plus"');
    expect(html).toContain('data-testid="super-today-day"');
  });

  it('today: the tab says Today and + is there', () => {
    const html = view(null, false);
    expect(todayTab(html)).toContain('Today');
    expect(html).toContain('data-testid="super-agenda-plus"');
  });

  it('at 390 the switch\'s Today button follows the label, and the tab row is there with only Today', () => {
    const html = view(past, true);
    expect(switchBtn(html)).toContain(name(past));
    expect(html).toContain('data-testid="super-page-tabs"');
    expect(view(null, true)).toContain('data-testid="super-agenda-plus"');
  });

  it('Back to today (picked null) brings "Today" back; picking today itself is today', () => {
    expect(todayTabLabel('Today', null, today, name)).toBe('Today');
    expect(todayTabLabel('Today', today, today, name)).toBe('Today');
    expect(todayTabLabel('Today', past, today, name)).toBe(name(past));
  });
});
