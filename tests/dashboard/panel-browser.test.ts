/**
 * The Super panel's Browser tab, window half (task super-sag-panel W3, UX 6-9): a click on the
 * picture lands on the page's CSS pixel (C4 metadata), modifier bits are CDP's, the socket's
 * panel frames and state parse strictly (C10: text drawn as text only), the tab sits after the
 * card tabs with the globe last, Today and the card stop being selected while it shows, the
 * phone gets the Mac-only line and a page with no Super running says to start it.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { clipboardKey, mapPoint, modsOf, PanelBrowser } = await import('../../dashboard/src/components/sleepy/super/PanelBrowser.js');
const { PagePanelView } = await import('../../dashboard/src/components/sleepy/super/PagePanelView.js');
const { parseChatLine, plainLine } = await import('../../dashboard/src/lib/chatProtocol.js');
const { PANEL_BROWSER_KEY, planPage } = await import('../../dashboard/src/components/sleepy/super/superPage.js');
const store = await import('../../dashboard/src/components/sleepy/super/panelBrowserStore.js');

const noop = () => {};

describe('mapPoint', () => {
  const rect = { left: 100, top: 50, width: 400, height: 300 };
  it('the fraction across the picture is the fraction across the page', () => {
    expect(mapPoint(300, 200, rect, { width: 800, height: 600 })).toEqual({ x: 400, y: 300 });
  });
  it('takes off the top bar offset and the pinch scale', () => {
    const frame = { width: 800, height: 600, metadata: { deviceWidth: 800, deviceHeight: 600, offsetTop: 40, pageScaleFactor: 2 } };
    expect(mapPoint(100, 50, rect, frame)).toEqual({ x: 0, y: -20 });
    expect(mapPoint(500, 350, rect, frame)).toEqual({ x: 400, y: 280 });
  });
  it('a point off the picture maps to nothing', () => {
    expect(mapPoint(50, 200, rect, { width: 800, height: 600 })).toBeNull();
    expect(mapPoint(300, 200, { ...rect, width: 0 }, { width: 800, height: 600 })).toBeNull();
  });
});

describe('modsOf', () => {
  it('uses CDP\'s bits: Alt 1, Ctrl 2, Meta 4, Shift 8', () => {
    expect(modsOf({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false })).toBe(1);
    expect(modsOf({ altKey: false, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(14);
  });
});

describe('clipboardKey: ⌘C/⌘X go to his clipboard, never to the hidden Chrome as keys', () => {
  const k = (key: string, code: string, m: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean }) =>
    ({ key, code, metaKey: !!m.meta, ctrlKey: !!m.ctrl, altKey: !!m.alt, shiftKey: !!m.shift });
  it('on a Mac ⌘C copies and ⌘X cuts; Ctrl+C, ⌥⌘C, ⇧⌘C and ⌘V do not', () => {
    expect(clipboardKey(k('c', 'KeyC', { meta: true }), true)).toBe('copy');
    expect(clipboardKey(k('x', 'KeyX', { meta: true }), true)).toBe('cut');
    expect(clipboardKey(k('C', 'KeyC', { meta: true }), true)).toBe('copy');
    expect(clipboardKey(k('c', 'KeyC', { ctrl: true }), true)).toBeNull();
    expect(clipboardKey(k('c', 'KeyC', { meta: true, alt: true }), true)).toBeNull();
    expect(clipboardKey(k('c', 'KeyC', { meta: true, shift: true }), true)).toBeNull();
    expect(clipboardKey(k('v', 'KeyV', { meta: true }), true)).toBeNull();
    expect(clipboardKey(k('c', 'KeyC', {}), true)).toBeNull();
  });
  it('off a Mac it is Ctrl; a non-Latin layout reads the physical key', () => {
    expect(clipboardKey(k('c', 'KeyC', { ctrl: true }), false)).toBe('copy');
    expect(clipboardKey(k('c', 'KeyC', { meta: true }), false)).toBeNull();
    expect(clipboardKey(k('с', 'KeyC', { meta: true }), true)).toBe('copy');
    expect(clipboardKey(k('ч', 'KeyX', { meta: true }), true)).toBe('cut');
    expect(clipboardKey(k('ç', 'Period', { meta: true }), true)).toBeNull();
  });
});

describe('the socket\'s panel frames (C10)', () => {
  const meta = (o: Record<string, unknown>) => parseChatLine(JSON.stringify({ type: '_meta', ...o }));
  it('a panel frame keeps its source and metadata', () => {
    const e = meta({ subtype: 'browser_frame', source: 'panel', data: 'AAA', width: 800, height: 600, url: 'https://x.test/', title: 'X', metadata: { deviceWidth: 800, deviceHeight: 600, offsetTop: 0, pageScaleFactor: 1 } });
    expect(e).toMatchObject({ kind: 'browser-frame', source: 'panel', frame: { width: 800, metadata: { deviceWidth: 800 } } });
  });
  it('the panel state strips control and bidi characters and refuses an unknown state', () => {
    const e = meta({ subtype: 'browser_state', source: 'panel', state: 'live', title: 'Pay‮gnp.exe', url: 'https://x.test/', superActing: { verb: 'click', at: 5 } });
    expect(e).toMatchObject({ kind: 'panel-browser-state', state: { state: 'live', title: 'Paygnp.exe', superActing: { verb: 'click', at: 5 } } });
    expect(meta({ subtype: 'browser_state', source: 'panel', state: 'exploded' })?.kind).not.toBe('panel-browser-state');
  });
  it('the panel\'s closed never reads as a chat\'s own browser closing', () => {
    expect(meta({ subtype: 'browser_state', source: 'panel', state: 'closed' })?.kind).toBe('panel-browser-state');
    expect(meta({ subtype: 'browser_state', state: 'closed' })?.kind).toBe('browser-closed');
  });
  it('plainLine caps and strips', () => {
    expect(plainLine('a\u0007b⁦c', 120)).toBe('abc');
    expect(plainLine('x'.repeat(300))).toHaveLength(120);
    expect(plainLine(42)).toBe('');
  });
});

describe('the Browser tab body', () => {
  it('the phone gets the Mac-only line', () => {
    const html = renderToStaticMarkup(createElement(PanelBrowser, { call: async () => null, superRunning: true, remote: true }));
    expect(html).toContain('data-state="remote"');
    expect(html).toContain('super.remote.browserMacOnly');
  });
  it('no Super running: start it first', () => {
    const html = renderToStaticMarkup(createElement(PanelBrowser, { call: async () => null, superRunning: false }));
    expect(html).toContain('data-state="no-super"');
    expect(html).not.toContain('panel-browser-address');
  });
  it('idle: the address row and the sign-in line', () => {
    const html = renderToStaticMarkup(createElement(PanelBrowser, { call: async () => null, superRunning: true }));
    expect(html).toContain('data-testid="panel-browser-address"');
    expect(html).toContain('data-testid="panel-browser-empty"');
  });
});

describe('the Browser tab in the row', () => {
  const tabs = { tabs: [{ key: 'p:a', kind: 'present', cards: ['a'] }], active: { key: 'p:a', kind: 'present', cards: ['a'] }, pick: noop, close: noop, reopen: noop, canReopen: false };
  const panel = (open: string | null) => ({ rect: { x: 840, y: 0, width: 600, height: 800 }, tabs: { x: 840, y: 0, width: 600, height: 48 }, ids: ['a'], open, switch: false });
  const view = (browser?: { open: boolean; selected: boolean; unseen?: boolean }) => renderToStaticMarkup(createElement(PagePanelView, {
    panel: panel(browser?.selected ? PANEL_BROWSER_KEY : 'a'), jobs: [], waiting: 0, tabs, nameOf: () => 'Board', side: 'chat', onSide: noop,
    today: createElement('div', { 'data-testid': 'today-body' }), todayLabel: 'Today',
    head: browser?.selected ? null : { readOnly: false, ask: noop, menu: [] },
    pageWidth: 1440, onWant: noop, detached: [], onBringBack: noop,
    browser: browser ? { open: browser.open, selected: browser.selected, unseen: !!browser.unseen, name: 'Example', onPick: noop, onClose: noop, onLeave: noop, menu: [], body: createElement('div', { 'data-testid': 'browser-body' }) } : undefined,
  } as never));

  it('no browser prop (the phone): no globe', () => {
    expect(view()).not.toContain('super-page-tabs-browser');
  });
  const termBase = { panel: panel('a'), jobs: [], waiting: 0, tabs, nameOf: () => 'Board', side: 'chat', onSide: noop,
    today: createElement('div'), todayLabel: 'Today', head: { readOnly: false, ask: noop, menu: [] },
    pageWidth: 1440, onWant: noop, detached: [], onBringBack: noop,
    browser: { open: false, selected: false, unseen: false, name: 'Example', onPick: noop, onClose: noop, onLeave: noop, menu: [], body: null } };
  const term = (open: boolean, selected: boolean) => ({ open, selected, name: 'Terminal', onPick: noop, onClose: noop, onLeave: noop,
    body: open ? createElement('div', { 'data-testid': 'term-body' }) : null });
  it('terminal: a Terminal button sits right before the globe; without it none', () => {
    const withT = renderToStaticMarkup(createElement(PagePanelView, { ...termBase, terminal: term(false, false) } as never));
    expect(withT).toContain('data-testid="super-page-tabs-terminal"');
    expect(withT.indexOf('super-page-tabs-terminal')).toBeLessThan(withT.indexOf('super-page-tabs-browser'));
    // No shell yet: no tab in the row, no body.
    expect(withT).not.toContain('data-testid="super-page-tab-terminal"');
    expect(renderToStaticMarkup(createElement(PagePanelView, termBase as never))).not.toContain('super-page-tabs-terminal');
  });
  it('terminal open and shown: a Terminal TAB in the row (never a window), its body in the panel, the card waits', () => {
    const html = renderToStaticMarkup(createElement(PagePanelView, { ...termBase, terminal: term(true, true) } as never));
    expect(html).toMatch(/data-testid="super-page-tab-terminal"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-testid="super-page-tab-terminal"/);
    expect(html).toContain('data-testid="term-body"');
    expect(html).not.toContain('aria-selected="true" data-testid="super-page-tab"');
  });
  it('terminal open, another tab shown: the tab stays in the row, its body is not drawn', () => {
    const html = renderToStaticMarkup(createElement(PagePanelView, { ...termBase, terminal: term(true, false) } as never));
    expect(html).toContain('data-testid="super-page-tab-terminal"');
    expect(html).not.toContain('data-testid="term-body"');
  });
  it('terminal shown wins over a selected browser', () => {
    const html = renderToStaticMarkup(createElement(PagePanelView, { ...termBase,
      browser: { ...termBase.browser, open: true, selected: true, body: createElement('div', { 'data-testid': 'browser-body' }) },
      terminal: term(true, true) } as never));
    expect(html).toContain('data-testid="term-body"');
    expect(html).not.toContain('data-testid="browser-body"');
  });
  it('closed: only the globe, last in the row', () => {
    const html = view({ open: false, selected: false });
    expect(html).toContain('data-testid="super-page-tabs-browser"');
    expect(html).not.toContain('data-testid="super-page-tab-browser"');
    expect(html.lastIndexOf('super-page-tabs-browser')).toBeGreaterThan(html.lastIndexOf('super-page-tab-close'));
  });
  it('shown: after the card tabs, selected alone, its body drawn', () => {
    const html = view({ open: true, selected: true });
    expect(html.indexOf('super-page-tab-browser"')).toBeGreaterThan(html.indexOf('data-testid="super-page-tab"'));
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="super-page-tab-browser"/);
    expect(html).not.toMatch(/aria-selected="true"[^>]*data-testid="super-page-tab"[ >]/);
    expect(html).not.toMatch(/aria-selected="true"[^>]*data-testid="super-page-tab-today"/);
    expect(html).toContain('data-testid="browser-body"');
    expect(html).not.toContain('super-panel-tab-ask');
  });
  it('open behind another tab with the Super acting: a dot', () => {
    const html = view({ open: true, selected: false, unseen: true });
    expect(html).toMatch(/super-page-tab-browser"[\s\S]*super-page-tab-dot--new/);
    expect(html).not.toContain('data-testid="browser-body"');
  });
});

describe('planPage with the Browser tab', () => {
  const items = [{ id: 'a', shape: 'square' }] as never;
  const view = { mode: 'present', cards: ['a'] } as never;
  const opts = { tabs: { cards: ['a'], show: ['a'], present: { count: 1 } } };
  it('draws no card, keeps it behind its tab, and is as wide as a card panel', () => {
    const withCard = planPage(items, view, { width: 1440, height: 900 }, opts);
    const p = planPage(items, view, { width: 1440, height: 900 }, { ...opts, browser: true });
    expect(p.page.open).toBe(PANEL_BROWSER_KEY);
    expect(p.cards.a.where).toBe('tab');
    expect(p.page.bar).toBeUndefined();
    expect(p.page.rect.width).toBe(withCard.page.rect.width);
  });
});

describe('panelBrowserStore: one panel browser per project', () => {
  it('the state, frames and teardown of another project never touch this one', () => {
    store.__resetPanelBrowserForTests();
    const seen: string[] = [];
    const off = store.subscribePanelBrowser('/p/a', (s) => seen.push(s?.state ?? 'none'));
    store.setPanelBrowser('/p/a', { state: 'live', title: 'A', url: 'https://a.test/' } as never);
    store.setPanelBrowser('/p/b', { state: 'closed' } as never);
    store.clearPanelBrowser('/p/b');
    expect(seen).toEqual(['live']);
    expect(store.readPanelBrowser('/p/a')).toMatchObject({ state: 'live', title: 'A' });
    expect(store.panelLiveKey('/p/a')).not.toBe(store.panelLiveKey('/p/b'));
    store.clearPanelBrowser('/p/a');
    expect(store.readPanelBrowser('/p/a')).toBeNull();
    expect(seen).toEqual(['live', 'none']);
    off();
  });
});
