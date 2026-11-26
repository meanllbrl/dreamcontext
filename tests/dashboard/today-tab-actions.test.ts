/**
 * The Today tab's actions (task super-sag-panel W1, owner 27 Nov: "şunları komple sil"): the Today
 * column has no head row; search, another day and "+" sit in the panel's tab row
 * (TodayTabActions) and drive the column through SuperAgenda's controlled `ctl` (C12). "+" opens a
 * line at the TOP of the list; the old last-row "Add to agenda" button is gone at every length.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import type { SuperPadItem } from '../../dashboard/src/lib/superTypes.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({}),
  useVaultId: () => ({ vault: 'acme', bus: new EventTarget() }),
  emitInstance: (bus: EventTarget, type: string, detail?: unknown) => { bus.dispatchEvent(new CustomEvent(type, { detail })); },
}));

const { SuperAgenda } = await import('../../dashboard/src/components/sleepy/super/SuperAgenda.js');
const { TodayTabActions, dayMenuDays, DAY_MENU_MAX } = await import('../../dashboard/src/components/sleepy/super/TodayTabActions.js');
type Ctl = import('../../dashboard/src/components/sleepy/super/TodayTabActions.js').TodayCtl;

const at = (day: number, h = 10) => new Date(2026, 10, day, h).getTime();
const item = (id: string, text: string, day: number, section: SuperPadItem['section'] = 'now'): SuperPadItem => ({ id, section, text, at: at(day), bornAt: at(day) });
const ctl = (over: Partial<Ctl> = {}): Ctl => ({ picked: null, searchOpen: false, query: '', adding: false, onPick: () => {}, onSearch: () => {}, onQuery: () => {}, onAdding: () => {}, ...over });
const base = (pad: SuperPadItem[]) => ({
  state: { queue: [] as never, pad, owed: [] as never },
  look: { live: () => null, titleFor: (s: string) => s, superTitle: 'Super' },
  canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {},
  onPadAdd: async () => {}, size: 'column' as const,
});
const fmtDay = (d: string) => `day:${d}`;

afterEach(() => { vi.useRealTimers(); });

describe('the Today column has no head row', () => {
  it.each([0, 1, 40])('%i lines: no head row, no title, no last-row add button', (n) => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const pad = Array.from({ length: n }, (_, i) => item(`p${i}`, `Line ${i}`, 27));
    const html = renderToStaticMarkup(createElement(SuperAgenda, { ...base(pad), ctl: ctl() }));
    expect(html).not.toContain('today-head');
    expect(html).not.toContain('today-title');
    expect(html).not.toContain('today-add-btn');
    expect(html).not.toContain('data-testid="super-agenda-plus"');
    expect(html).not.toContain('data-testid="super-agenda-add"');
    expect(html).not.toContain('data-testid="super-agenda-search-open"');
  });
  it('"+" (ctl.adding) opens the line at the TOP of the list, above the filter', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const html = renderToStaticMarkup(createElement(SuperAgenda, { ...base([item('a', 'One', 27)]), ctl: ctl({ adding: true }) }));
    const line = html.indexOf('data-testid="today-addline"');
    expect(line).toBeGreaterThan(-1);
    expect(html).toContain('data-testid="super-agenda-add-input"');
    expect(line).toBeLessThan(html.indexOf('today-seg'));
    expect(html.match(/data-testid="super-agenda-add"/g)?.length).toBe(1);
  });
  it('no add line on another day, while searching, or read only', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const b = base([item('a', 'One', 27)]);
    expect(renderToStaticMarkup(createElement(SuperAgenda, { ...b, ctl: ctl({ adding: true, picked: '2026-11-25' }) }))).not.toContain('today-addline');
    expect(renderToStaticMarkup(createElement(SuperAgenda, { ...b, ctl: ctl({ adding: true, searchOpen: true, query: 'One' }) }))).not.toContain('today-addline');
    expect(renderToStaticMarkup(createElement(SuperAgenda, { ...b, readOnly: true, ctl: ctl({ adding: true }) }))).not.toContain('today-addline');
  });
  it('a picked day is the day shown; picked null follows today', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const b = base([item('old', 'Old line', 25), item('new', 'New line', 27)]);
    const past = renderToStaticMarkup(createElement(SuperAgenda, { ...b, ctl: ctl({ picked: '2026-11-25' }) }));
    expect(past).not.toContain('today-seg');
    const now = renderToStaticMarkup(createElement(SuperAgenda, { ...b, ctl: ctl({ picked: null }) }));
    expect(now).toContain('today-seg');
  });
  it('the search query from ctl filters the column (results replace the lists)', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const b = base([item('a', 'Paddle fatura', 27), item('b', 'Başka iş', 27)]);
    const html = renderToStaticMarkup(createElement(SuperAgenda, { ...b, ctl: ctl({ searchOpen: true, query: 'paddle' }) }));
    expect(html).toContain('data-testid="super-agenda-results"');
    expect(html).toContain('Paddle');
    expect(html).not.toContain('Başka iş');
  });
  it('without ctl the stage card sizes keep their own head (unchanged)', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const { size: _s, ...b } = base([item('a', 'One', 27)]);
    const html = renderToStaticMarkup(createElement(SuperAgenda, { ...b, size: 'large' }));
    expect(html).toContain('data-testid="super-agenda-search-open"');
    expect(html).toContain('data-testid="super-agenda-plus"');
  });
});

describe('TodayTabActions: search, another day and "+" in the tab row', () => {
  it('today: search, the day menu button and "+" in one group', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    const html = renderToStaticMarkup(createElement(TodayTabActions, { ctl: ctl(), canAdd: true, loadDays: async () => [], fmtDay }));
    expect(html).toContain('role="group"');
    expect(html).toContain('data-testid="super-today-search"');
    expect(html).toContain('data-testid="super-today-day"');
    expect(html).toContain('data-testid="super-agenda-plus"');
    expect(html).toContain('aria-label="Add to agenda"');
  });
  it('"+" is hidden on another day and without an owner key; the search field replaces the icons', () => {
    vi.useFakeTimers({ now: at(27, 15), toFake: ['Date'] });
    expect(renderToStaticMarkup(createElement(TodayTabActions, { ctl: ctl({ picked: '2026-11-25' }), canAdd: true, loadDays: async () => [], fmtDay }))).not.toContain('super-agenda-plus');
    expect(renderToStaticMarkup(createElement(TodayTabActions, { ctl: ctl(), canAdd: false, loadDays: async () => [], fmtDay }))).not.toContain('super-agenda-plus');
    const open = renderToStaticMarkup(createElement(TodayTabActions, { ctl: ctl({ searchOpen: true, query: 'x' }), canAdd: true, loadDays: async () => [], fmtDay }));
    expect(open).toContain('data-testid="super-agenda-search-input"');
    expect(open).toContain('data-testid="super-agenda-search-close"');
    expect(open).not.toContain('super-agenda-plus');
    expect(open).not.toContain('super-today-day');
  });
  it('no day menu without loadDays (the phone)', () => {
    const html = renderToStaticMarkup(createElement(TodayTabActions, { ctl: ctl(), canAdd: true, fmtDay }));
    expect(html).not.toContain('super-today-day');
  });
});

describe('dayMenuDays: Today, Yesterday, then earlier days that have an agenda', () => {
  it('newest first, no future day, no repeats, at most DAY_MENU_MAX', () => {
    const days = ['2026-11-28', '2026-11-20', '2026-11-25', '2026-11-26', '2026-11-25', 'junk'];
    expect(dayMenuDays('2026-11-27', days)).toEqual(['2026-11-27', '2026-11-26', '2026-11-25', '2026-11-20']);
    const many = Array.from({ length: 40 }, (_, i) => `2026-10-${String(i % 28 + 1).padStart(2, '0')}`);
    const list = dayMenuDays('2026-11-27', many);
    expect(list.length).toBe(DAY_MENU_MAX);
    expect(list.slice(0, 2)).toEqual(['2026-11-27', '2026-11-26']);
  });
  it('Today and Yesterday are listed even with no file', () => {
    expect(dayMenuDays('2026-12-01', [])).toEqual(['2026-12-01', '2026-11-30']);
  });
});
