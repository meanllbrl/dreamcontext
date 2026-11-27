/**
 * A card in the Super page's panel has ONE header: its tab (task super-sag-panel W2, owner 26 Nov:
 * "double row gibi duruyor"). Hosted with `chrome: 'panel'`, every kind draws no lights, no hover
 * actions, no card head and no board head of its own; the tab row carries Ask the Super, Full
 * screen and ⋯ as panelActionsOf decides (End session for a job's chat, Open stage for a member
 * card). A floating card on the stage keeps its chrome. One picture has no "1 / 1" bar row.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { QueryClient, QueryClientProvider } from '../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js';
import { CONTAINER_KINDS, type SuperContainer as Container } from '../../dashboard/src/lib/superTypes.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}) }),
  useVault: () => ({ vault: 'acme' }),
  useVaultId: () => ({ vault: 'acme', bus: new EventTarget() }),
  emitInstance: () => {},
}));

const { SuperContainer } = await import('../../dashboard/src/components/sleepy/super/SuperContainer.js');
const { panelActionsOf } = await import('../../dashboard/src/components/sleepy/super/panelActions.js');
const { BoardEmbed } = await import('../../dashboard/src/components/sleepy/chat/BoardEmbed.js');
const { PagePanelView } = await import('../../dashboard/src/components/sleepy/super/PagePanelView.js');

const refOf: Record<Container['kind'], string> = {
  chat: 'sess-1', insight: 'dau', task: 'fix-it', knowledge: 'notes', whiteboard: 'plan', board: '_dream_context/x.excalidraw.md',
  web: 'https://example.com', image: 'a.png', pdf: 'a.pdf', video: 'a.mp4', browser: 'sess-1', team: 'job-1', agenda: 'agenda', member: 'routines',
};
const cardOf = (kind: Container['kind']): Container => ({ id: `c-${kind}`, kind, ref: refOf[kind], shape: 'square', place: 'float' } as Container);
const noop = () => {};
const actions = {
  onSideBySide: noop, onToOthers: noop, onAskAbout: noop, onClose: noop, onEndSession: noop, onKeepRunning: noop,
  onMinimize: noop, onLoadWeb: noop, onOpenPage: noop, onSize: noop, onFullscreen: noop, onPress: noop,
};
const render = (kind: Container['kind'], where: 'present' | 'float', chrome?: 'panel') => {
  const qc = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc },
    createElement(SuperContainer, {
      ...actions,
      container: cardOf(kind),
      plan: { id: `c-${kind}`, rect: { x: 0, y: 48, width: 600, height: 700 }, where, shape: 'square', owner: false, z: 1, ...(chrome ? { chrome } : {}) },
      title: `A ${kind}`, pending: false, webLive: false, viewReady: false, asksOwner: false, shownSlot: false,
    } as never)));
};
/** Every header row a hosted card could draw of its own. */
const HEADERS = /class="(super-light [^"]*|super-card-actions|super-card-head|super-card-large-head|chat-board-head)"/g;
const headers = (html: string) => (html.match(HEADERS) ?? []).length;

describe('a card hosted in the panel draws no header of its own (C13)', () => {
  it.each(CONTAINER_KINDS.map((k) => [k]))('%s: 0 header rows in the panel', (kind) => {
    const html = render(kind, 'present', 'panel');
    expect(headers(html)).toBe(0);
    expect(html).toContain('data-chrome="panel"');
  });

  it('the same card presented on the stage (no panel) keeps its lights and actions', () => {
    const html = render('task', 'present');
    expect(headers(html)).toBeGreaterThan(0);
    expect(html).not.toContain('data-chrome');
  });

  it('a floating card keeps its chrome', () => {
    expect(headers(render('image', 'float'))).toBeGreaterThan(0);
  });

  it('a board read in the panel has no head row (bare); in the transcript it keeps "Full screen"', () => {
    const qc = new QueryClient();
    const wrap = (bare: boolean) => renderToStaticMarkup(createElement(QueryClientProvider, { client: qc },
      createElement(BoardEmbed, { path: '_dream_context/x.excalidraw.md', onOpenBoard: noop, bare })));
    expect(headers(wrap(true))).toBe(0);
    expect(headers(wrap(false))).toBe(1);
  });
});

describe('panelActionsOf: the tab row\'s actions for the shown card', () => {
  it('Ask always; Full screen when the card reports one', () => {
    expect(panelActionsOf(cardOf('image'), { remote: false, canFull: true })).toMatchObject({ ask: true, full: true });
    expect(panelActionsOf(cardOf('insight'), { remote: false, canFull: false }).full).toBe(false);
  });
  it('a job\'s chat keeps End session and its read-only tag', () => {
    const a = panelActionsOf(cardOf('chat'), { remote: false, canFull: false });
    expect(a.menu).toContain('endSession');
    expect(a.readOnly).toBe(true);
  });
  it('a member card keeps Open stage', () => {
    expect(panelActionsOf(cardOf('team'), { remote: false, canFull: false, team: true }).menu).toContain('openStage');
  });
  it('task, knowledge and whiteboard open in their page; the phone gets no To Others, End session or Open stage', () => {
    for (const k of ['task', 'knowledge', 'whiteboard'] as const) expect(panelActionsOf(cardOf(k), { remote: false, canFull: false }).menu).toContain('openPage');
    expect(panelActionsOf(cardOf('image'), { remote: false, canFull: false }).menu).toEqual(['toOthers']);
    const remote = panelActionsOf(cardOf('chat'), { remote: true, canFull: false });
    expect(remote.menu).not.toContain('toOthers');
    expect(remote.menu).not.toContain('endSession');
    expect(panelActionsOf(cardOf('team'), { remote: true, canFull: false, team: true }).menu).not.toContain('openStage');
  });
});

describe('the tab row: Today\'s actions with Today selected, the card\'s with a card tab', () => {
  const tabsOf = (active: boolean) => ({
    tabs: [{ key: 'p:a', kind: 'present', cards: ['a'] }], active: active ? { key: 'p:a', kind: 'present', cards: ['a'] } : null,
    pick: noop, close: noop, reopen: noop, canReopen: false,
  });
  const panel = (open: string | null) => ({ rect: { x: 840, y: 0, width: 600, height: 800 }, tabs: { x: 840, y: 0, width: 600, height: 48 }, ids: ['a'], open, switch: false });
  const view = (active: boolean) => renderToStaticMarkup(createElement(PagePanelView, {
    panel: panel(active ? 'a' : null), jobs: [], waiting: 0, tabs: tabsOf(active), nameOf: () => 'Board', side: 'chat', onSide: noop,
    today: createElement('div', { 'data-testid': 'today-body' }), todayLabel: 'Wed, Nov 25',
    todayActions: createElement('span', { 'data-testid': 'today-acts' }),
    head: active ? { readOnly: false, ask: noop, full: noop, menu: [] } : null,
    pageWidth: 1440, onWant: noop, detached: [], onBringBack: noop,
  } as never));
  it('Today selected: its actions, its label, the divider', () => {
    const html = view(false);
    expect(html).toContain('data-testid="today-acts"');
    expect(html).not.toContain('super-panel-tab-ask');
    expect(html).toContain('Wed, Nov 25');
    expect(html).toContain('data-testid="super-panel-divider"');
    expect(html).toContain('role="separator"');
  });
  it('a card tab: Ask, Full screen and ⋯, no Today actions', () => {
    const html = view(true);
    expect(html).not.toContain('data-testid="today-acts"');
    expect(html).toContain('data-testid="super-panel-tab-ask"');
    expect(html).toContain('data-testid="super-panel-tab-full"');
    expect(html).toContain('data-testid="super-panel-tab-more"');
  });
});
