/**
 * The phone's Widgets tab (widget-ekleme-2 W2: R2-AC1, AC3, AC4, AC8, AC13): the tab bar's order,
 * the board's faces and states, the Add widget groups, the drag's slot move, the board kept without
 * pictures, and a widget's tap reaching the Super's Agenda.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const S = vi.hoisted(() => ({ data: undefined as unknown, link: { state: null as unknown, reachable: false } }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: 'en', setLocale: () => {} }), useOwnerCardT: () => t };
});
vi.mock('../../dashboard/src/context/ThemeContext.js', () => ({ useTheme: () => ({ theme: 'system', resolved: 'dark', setTheme: () => {} }) }));
vi.mock('../../dashboard/src/components/handsfree/phone/phoneState.js', () => ({ usePhoneLink: () => S.link, handOffToOffPage: vi.fn() }));
vi.mock('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js', async (orig) => ({
  ...(await orig<object>()),
  useQuery: () => ({ data: S.data, error: null, isLoading: false, refetch: async () => {} }),
  useQueryClient: () => ({ invalidateQueries: async () => {}, setQueryData: () => {} }),
}));
vi.mock('../../dashboard/src/hooks/useThreads.js', () => ({ useThreadsUnread: () => ({ count: 0, priority: false }) }));
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({ phoneAllows: () => true, isMacPhoneSurface: () => true, isPhoneSurface: () => true }));

const store = new Map<string, string>();
(globalThis as { sessionStorage?: unknown }).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

const W = await import('../../dashboard/src/components/phone/PhoneWidgets.js');
const G = await import('../../dashboard/src/components/phone/PhoneWidgetGallery.js');
const D = await import('../../dashboard/src/components/phone/PhoneSuperDoors.js');
const { PhoneTabBar } = await import('../../dashboard/src/components/phone/glass/PhoneTabBar.js');
const { PhoneHome } = await import('../../dashboard/src/components/phone/PhoneHome.js');

const NOW = Date.parse('2026-12-12T10:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
type Item = import('../../dashboard/src/components/phone/PhoneWidgets.js').BoardItemView;
const dc = (id: 'waiting' | 'now', over: Partial<Item> = {}): Item => ({
  source: 'dc', key: 'aaaaaaaaaaaaaaaa', vault: 'acme', id, title: id, size: id === 'waiting' ? 'medium' : 'small',
  sizes: id === 'waiting' ? ['small', 'medium', 'large'] : ['small', 'medium'], state: 'on', doc: null, image: null,
  fetchedAt: at(0), error: null, rows: id === 'waiting' ? ['Widget çizimine onay', 'npm login', 'Telegram sesli yanıt', 'four'] : ['Kaydırma premium'],
  count: id === 'waiting' ? 3 : 4, installed: false, every: 15, ...over,
});
const app = (over: Partial<Item> = {}): Item => ({
  source: 'app', key: 'bbbbbbbbbbbbbbbb', vault: 'ege', id: 'seri', title: 'Seri', size: 'small', sizes: ['small', 'medium'],
  app: { hash: 'bbbbbbbbbbbbbbbb', slug: 'ege', name: 'Ege', vault: 'ege', installed: false, scriptV: null },
  state: 'on', doc: { big: { value: '12', label: 'gün üst üste' } }, image: null, fetchedAt: at(3), error: null,
  installed: false, every: 15, ...over,
});
const board = (items: Item[], dcHome: 'ok' | 'no_fixed_host' = 'ok') => ({ items, homeScreen: { dc: dcHome } });
const renderBoard = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(W.PhoneWidgets, {
  asleep: false, onWake: () => {}, onOpenAgenda: () => {}, onOpenChats: () => {}, now: NOW, ...props,
} as never));

beforeEach(() => { store.clear(); S.data = undefined; });

describe('the tab bar (R2-AC1)', () => {
  it('Chats · Widgets · Apps · Threads, Widgets selected on its tab', () => {
    const html = renderToStaticMarkup(createElement(PhoneTabBar, {
      tab: 'widgets', onTab: () => {}, waiting: 0,
      labels: { chats: 'C', widgets: 'W', apps: 'A', bar: 'bar' },
      threads: { label: 'T', count: 0, aria: 'T', onOpen: () => {} },
    }));
    expect(html).toMatch(/pg-tab-chats[\s\S]*pg-tab-widgets[\s\S]*pg-tab-apps[\s\S]*pg-tab-threads/);
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="pg-tab-widgets"/);
  });

  it('the Widgets tab: its title and + in the header, no project strip, the board under it', () => {
    store.set('dc-phone-tab', 'widgets');
    S.data = board([dc('waiting'), dc('now')]);
    const html = renderToStaticMarkup(createElement(PhoneHome, {
      chats: { rows: [], liveAnswered: true, hiddenIds: new Set<string>() } as never, live: undefined, projects: ['acme'],
      layout: 'phone', readVault: 'acme', onIntent: () => {}, now: NOW,
    } as never));
    expect(html).toContain('class="pg-wd-h1">phone.widgets.title<');
    expect(html).toContain('data-testid="pg-wd-add"');
    expect(html).not.toContain('pg-search');
    expect(html).not.toContain('data-testid="pg-pen"');
    expect(html).toContain('data-testid="pg-wd-board"');
  });
});

describe('the board (R2-AC1, AC8)', () => {
  it('Waiting on you (medium): the pink count and three rows; Now (small): the number and one row', () => {
    S.data = board([dc('waiting'), dc('now'), app()]);
    const html = renderBoard();
    const waiting = html.slice(html.indexOf('pg-wd-dc-waiting'), html.indexOf('pg-wd-dc-now'));
    expect(waiting).toContain('data-size="medium"');
    expect(waiting).toMatch(/class="pg-wd-count" data-tone="waiting">3</);
    expect((waiting.match(/<li /g) ?? []).length).toBe(3);
    expect(waiting).toContain('Widget çizimine onay');
    expect(waiting).not.toContain('four');
    const now = html.slice(html.indexOf('pg-wd-dc-now'), html.indexOf('pg-wd-app-seri'));
    expect(now).toMatch(/class="pg-wd-big"[^>]*>4</);
    expect(now).toContain('phone.widgets.now.unit');
    expect((now.match(/<li /g) ?? []).length).toBe(1);
    // The App widget: its face from the doc, its App and age underneath.
    const a = html.slice(html.indexOf('pg-wd-app-seri'));
    expect(a).toContain('12');
    expect(a).toContain('Ege · phone.widgets.ago.min');
  });

  it('states: Super is off, App stopped, Needs your OK, Mac asleep, couldn\'t refresh', () => {
    S.data = board([
      dc('waiting', { state: 'super_off' }),
      app({ id: 'a', state: 'stopped' }),
      app({ id: 'b', state: 'changed' }),
      app({ id: 'c', error: { code: 'x', text: 'down' } }),
    ]);
    const html = renderBoard();
    expect(html).toMatch(/data-dim="true" data-state="super_off"[\s\S]*?phone\.widgets\.superOff/);
    expect(html).toMatch(/pg-wd-app-a[\s\S]*?phone\.widgets\.stopped[\s\S]*?phone\.widgets\.stoppedBody/);
    expect(html).toMatch(/pg-wd-app-b[\s\S]*?phone\.widgets\.changed[\s\S]*?class="pg-wd-pill">phone\.widgets\.needsOk/);
    expect(html).toMatch(/pg-wd-app-c[\s\S]*?class="pg-wd-foot">phone\.widgets\.error/);
    const asleep = renderBoard({ asleep: true });
    expect(asleep).toContain('phone.widgets.asleep');
    expect(asleep).toMatch(/data-dim="true"/);
  });

  it('empty: "No widgets · Tap + to add one"; no answer yet: the skeleton, never the empty board', () => {
    S.data = board([]);
    expect(renderBoard()).toContain('data-testid="pg-wd-empty"');
    S.data = undefined;
    const html = renderBoard();
    expect(html).toContain('data-testid="pg-wd-loading"');
    expect(html).not.toContain('pg-wd-empty');
  });

  it('the kept board drops pictures (the last-known cap), nothing else', () => {
    const b = board([app({ image: 'data:image/jpeg;base64,AAAA' }), dc('now')]);
    const kept = W.boardForKeeping(b);
    expect(kept.items[0].image).toBeNull();
    expect(kept.items[1]).toBe(b.items[1]);
    expect(b.items[0].image).not.toBeNull();
  });
});

describe('moving and sizing (R2-AC4)', () => {
  it('a dragged widget takes the slot of the one under the finger; the rest shift', () => {
    expect(W.moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(W.moveItem(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(W.moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
  });

  it('the long-press menu keeps its own width inside a 390 screen, whatever the widget', () => {
    // A small widget in the right column: the lifted copy keeps 172 px, the menu its own 260, on screen.
    const right = W.menuBox({ left: 202, width: 172 }, 390);
    expect(right).toEqual({ cardLeft: 202, cardWidth: 172, menuLeft: 114, menuWidth: W.WIDGET_MENU_W });
    expect(right.menuLeft + right.menuWidth).toBeLessThanOrEqual(390 - 12);
    // A small widget on the left: the menu starts under its left edge.
    expect(W.menuBox({ left: 16, width: 172 }, 390)).toMatchObject({ cardLeft: 16, menuLeft: 16, menuWidth: 260 });
    // A full-width widget, and a screen narrower than the menu.
    expect(W.menuBox({ left: 16, width: 358 }, 390)).toMatchObject({ cardWidth: 358, menuLeft: 16 });
    expect(W.menuBox({ left: 10, width: 300 }, 240)).toEqual({ cardLeft: 12, cardWidth: 216, menuLeft: 12, menuWidth: 216 });
  });

  it('rows per size: Waiting 1/3/6, Now 1/4', () => {
    expect([W.dcRowsAt('waiting', 'small'), W.dcRowsAt('waiting', 'medium'), W.dcRowsAt('waiting', 'large')]).toEqual([1, 3, 6]);
    expect([W.dcRowsAt('now', 'small'), W.dcRowsAt('now', 'medium')]).toEqual([1, 4]);
  });

  it('age words', () => {
    const t = (k: string) => k;
    expect(W.agoText(at(0), NOW, t)).toBe('phone.widgets.ago.now');
    expect(W.agoText(at(12), NOW, t)).toBe('phone.widgets.ago.min');
    expect(W.agoText(null, NOW, t)).toBe('');
  });
});

describe('Add widget (R2-AC3)', () => {
  const src = (source: 'dc' | 'app', vault: string, key: string) => ({ source, key, name: source === 'dc' ? 'dreamcontext' : key, vault, widgets: [] });
  it('dreamcontext first, a project name beside it only when two projects offer it; each App with its project', () => {
    const one = G.galleryGroups([src('app', 'ege', 'kalori'), src('dc', 'acme', 'd1')]);
    expect(one.map((g) => [g.source, g.sub])).toEqual([['dc', null], ['app', 'ege']]);
    const two = G.galleryGroups([src('dc', 'acme', 'd1'), src('app', 'ege', 'k'), src('dc', 'beta', 'd2')]);
    expect(two.map((g) => [g.source, g.sub])).toEqual([['dc', 'acme'], ['dc', 'beta'], ['app', 'ege']]);
  });
});

describe('a widget\'s tap (R2-AC13)', () => {
  it('the request waits for that project\'s Super chat, is taken once, and goes stale', () => {
    D.requestPhoneAgenda('acme', 'now');
    expect(D.takePhoneAgenda('beta')).toBeNull();
    expect(D.takePhoneAgenda('acme')).toBe('now');
    expect(D.takePhoneAgenda('acme')).toBeNull();
    D.requestPhoneAgenda('acme', 'waiting');
    expect(D.takePhoneAgenda('acme', Date.now() + 60_000)).toBeNull();
  });
});
