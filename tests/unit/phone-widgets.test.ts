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
  const src = (source: 'dc' | 'app', vault: string, key: string) => ({ source, key, name: source === 'dc' ? 'dreamcontext' : key, vault,
    widgets: [{ id: source === 'dc' ? 'waiting' : 'kalori', title: 't', line: '', sizes: ['small' as const], every: 15, added: false }] });
  it('the Apps first, each with its project; then ONE dreamcontext group, however many projects offer it (owner 2026-12-12)', () => {
    const one = G.galleryGroups([src('app', 'ege', 'kalori'), src('dc', 'acme', 'd1')]);
    expect(one.map((g) => [g.source, g.sub])).toEqual([['app', 'ege'], ['dc', null]]);
    const two = G.galleryGroups([src('dc', 'acme', 'd1'), src('app', 'ege', 'k'), src('dc', 'beta', 'd2')]);
    expect(two.map((g) => [g.source, g.sub])).toEqual([['app', 'ege'], ['dc', null]]);
  });
});

// ─── The Threads widget (threads-widget W2: TW-AC5, AC6, AC7, AC9) ────────────────────────

const TM = await import('../../dashboard/src/components/threads/threadsModel.js');
const { landingPath, renderMacLoginPage } = await import('../../src/server/handsfree-login.js');
type Face = import('../../dashboard/src/components/phone/PhoneWidgets.js').AgentsFaceView;
const REF = 'acme:pr-mesaj:2026-12-12T09:00:00.000Z';
const face = (n: number, over: Partial<Face> = {}): Face => ({
  id: `member:acme:agent${n}`, kind: 'member', vault: 'acme', slug: `agent${n}`, name: `Agent ${n}`, n: n + 1, asking: false,
  look: { initials: `A${n}`, tone: n }, open: `#chat/acme/member/agent${n}`, ...over,
});
const threadsItem = (size: 'small' | 'medium' | 'large', model: Item['agents'], over: Partial<Item> = {}): Item => ({
  source: 'dc', key: 'cccccccccccccccc', vault: '', scope: 'threads', id: 'threads', title: 'Agents', size, sizes: ['small', 'medium', 'large'],
  state: 'on', doc: null, image: null, fetchedAt: at(1), error: null, installed: false, every: 15, agents: model, ...over,
});
const model = (faces: Face[], more = 0) => ({ faces, more });

describe('the agents widget face (threads-sohbet-listesi D1-D4)', () => {
  it('cells per size: small 4, medium 8, large 16; +N in the last slot when more; never an empty circle', () => {
    const many = Array.from({ length: 20 }, (_, i) => face(i));
    expect(W.agentsCells({ faces: many.slice(0, 8), more: 1 }, 'medium').map((c) => Object.keys(c)[0])).toEqual([...Array(7).fill('face'), 'plus']);
    expect(W.agentsCells({ faces: many.slice(0, 8), more: 1 }, 'medium').at(-1)).toEqual({ plus: 2 });
    expect(W.agentsCells({ faces: many.slice(0, 4), more: 0 }, 'small')).toHaveLength(4);
    expect(W.agentsCells({ faces: many.slice(0, 5), more: 0 }, 'small').at(-1)).toEqual({ plus: 2 });
    expect(W.agentsCells({ faces: many.slice(0, 16), more: 4 }, 'large').at(-1)).toEqual({ plus: 5 });
    expect(W.agentsCells({ faces: many.slice(0, 2), more: 0 }, 'large').map((c) => Object.keys(c)[0])).toEqual(['face', 'face']);
    expect(W.agentsCells({ faces: [], more: 0 }, 'medium')).toEqual([]);
  });

  it('medium draws only the real faces with their names, red counts, the orange "!" for one waiting', () => {
    S.data = board([threadsItem('medium', model([face(0, { asking: true }), face(1, { n: 0 }), face(2, { n: 140 })]))]);
    const html = renderBoard();
    expect(html).toContain('data-scope="threads"');
    expect((html.match(/data-thcell="face"/g) ?? []).length).toBe(3);
    expect(html).not.toContain('data-thcell="empty"');
    expect(html).toMatch(/class="pg-th-badge" data-asking="true">!</);
    expect(html).toMatch(/class="pg-th-badge">99\+</);
    expect((html.match(/class="pg-th-badge"/g) ?? []).length).toBe(2);
    expect(html).toContain('<span class="pg-th-name">Agent 1</span>');
    expect(html).toContain(`data-thopen="${face(0).open}"`);
    expect(html).toContain('<span class="pg-wd-caption">phone.widgets.threads.title</span>');
  });

  it('no agents: a calm line; asleep: dimmed with the Mac asleep foot', () => {
    S.data = board([threadsItem('medium', model([]))]);
    expect(renderBoard()).toContain('data-testid="pg-th-none"');
    S.data = board([threadsItem('medium', model([face(0)]))]);
    const html = renderBoard({ asleep: true });
    expect(html).toMatch(/pg-th-card"[^>]*data-dim="true"/);
    expect(html).toContain('phone.widgets.asleep');
  });
});

describe('the agents widget tap (C5)', () => {
  it("a face opens that agent's chat; +N, the edge or a link of any other shape opens Chats", () => {
    expect(W.agentsTapHash('#chat/acme/member/agent1')).toBe('#chat/acme/member/agent1');
    expect(W.agentsTapHash('#chat/Orbit%20Garden/super')).toBe('#chat/Orbit%20Garden/super');
    expect(W.agentsTapHash('#chats')).toBe('#chats');
    expect(W.agentsTapHash(undefined)).toBe('#chats');
    expect(W.agentsTapHash('https://evil.example/#chat/acme/super')).toBe('#chats');
    expect(W.agentsTapHash('#chat/acme/member/../../x')).toBe('#chats');
  });

  it('the address target: a ref of the right shape opens it, anything else opens Unreads or nothing', () => {
    expect(TM.threadsTargetFromHash(`#threads/post/${encodeURIComponent(REF)}`)).toEqual({ kind: 'post', ref: REF });
    expect(TM.threadsTargetFromHash('#threads/unread')).toEqual({ kind: 'unread' });
    expect(TM.threadsTargetFromHash('#threads/post/not-a-ref')).toEqual({ kind: 'unread' });
    expect(TM.threadsTargetFromHash('#threads/post/%E0%A4%A')).toEqual({ kind: 'unread' });
    expect(TM.threadsTargetFromHash('#threads/post/a%3Ab%0Ac')).toEqual({ kind: 'unread' });
    expect(TM.threadsTargetFromHash('#threads/post/<script>')).toBeNull();
    expect(TM.threadsTargetFromHash('#widgets')).toBeNull();
    expect(TM.threadsTargetFromHash('')).toBeNull();
  });
});

describe('the Threads widget in Add widget (TW-AC5)', () => {
  const thr = { source: 'dc' as const, scope: 'threads' as const, key: 'cccccccccccccccc', name: 'dreamcontext', vault: '', widgets: [{ id: 'threads', title: 'Threads', line: '', sizes: ['small', 'medium', 'large'] as const, every: 15, added: false }] };
  const vaultDc = (vault: string) => ({ source: 'dc' as const, key: `k-${vault}`, name: 'dreamcontext', vault, widgets: [{ id: 'waiting', title: 'w', line: '', sizes: ['medium'] as const, every: 15, added: false }, { id: 'now', title: 'n', line: '', sizes: ['small'] as const, every: 15, added: true }] });
  it('is the first row of the one dreamcontext group, added through its own source', () => {
    const gs = G.galleryGroups([thr as never, vaultDc('acme') as never]);
    expect(gs.map((g) => [g.source, g.sub, g.rows.map((r) => `${r.src.key}:${r.w.id}`)])).toEqual([
      ['dc', null, ['cccccccccccccccc:threads', 'k-acme:waiting', 'k-acme:now']],
    ]);
  });

  it('several projects: Waiting on you and Now once each, every project\'s copy a choice; added only when all are', () => {
    const gs = G.galleryGroups([thr as never, vaultDc('acme') as never, vaultDc('beta') as never, vaultDc('gamma') as never]);
    expect(gs).toHaveLength(1);
    const rows = gs[0].rows;
    expect(rows.map((r) => r.w.id)).toEqual(['threads', 'waiting', 'now']);
    expect(rows[1].choices!.map((c) => `${c.src.key}:${c.w.id}`)).toEqual(['k-acme:waiting', 'k-beta:waiting', 'k-gamma:waiting']);
    expect(rows[1].w.added).toBe(false);
    expect(rows[2].w.added).toBe(true);
    expect(rows[0].choices).toBeUndefined();
  });

  it('with no project offering Waiting on you, Threads is its own dreamcontext group, after the Apps', () => {
    const gs = G.galleryGroups([{ source: 'app', key: 'ege', name: 'Ege', vault: 'ege', widgets: [] }, thr as never]);
    expect(gs.map((g) => [g.source, g.rows.map((r) => r.w.id)])).toEqual([['app', []], ['dc', ['threads']]]);
  });
});

describe('a Home Screen tap survives the sign-in (TW-AC9)', () => {
  it('only a Threads target is kept; any other hash lands on /', () => {
    expect(landingPath('#threads/unread')).toBe('/#threads/unread');
    const enc = `#threads/post/${encodeURIComponent(REF)}`;
    expect(landingPath(enc)).toBe(`/${enc}`);
    for (const h of ['', '#', '#threads', '#threads/post/', '#threads/post/a b', '#threads/post/x"><script>', '#//evil.example', '#threads/unread/x', `#threads/post/${'a'.repeat(1201)}`]) {
      expect(landingPath(h), h).toBe('/');
    }
  });

  it('a Home Screen widget\'s own tap link survives the sign-in too', () => {
    expect(landingPath('#widgets/w/0123456789abcdef/kilo')).toBe('/#widgets/w/0123456789abcdef/kilo');
    expect(landingPath('#widgets/w/0123456789abcdef/')).toBe('/#widgets/w/0123456789abcdef/');
    for (const h of ['#widgets/w/0123456789abcdef', '#widgets/w/0123456789ABCDEF/kilo', '#widgets/w/0123456789abcdef/Kilo', '#widgets/w/0123456789abcdef/kilo/x']) {
      expect(landingPath(h), h).toBe('/');
    }
  });

  it('an agent\'s chat and the Chats list survive the sign-in (the agents widget\'s taps)', () => {
    for (const h of ['#chat/Orbit%20Garden/super', '#chat/Orbit%20Garden/member/darwin', '#chats']) expect(landingPath(h), h).toBe(`/${h}`);
    for (const h of ['#chat/a/b', '#chat//super', '#chat/x/member/Darwin', '#chats/x', '#chat/x/super/y']) expect(landingPath(h), h).toBe('/');
  });

  it('a widget\'s grant rides the page and is spent with no form shown; a bad one is dropped', () => {
    const G = 'Gr4nt_abcdefghijklmnopqrstuvwxyz0123456789';
    const { html } = renderMacLoginPage('en', { revoked: false, qrFailed: false, grant: G, fixedHost: true });
    expect(html).toContain(`"grant":"${G}"`);
    expect(html).toContain('send({grant:d.grant}');
    const bad = renderMacLoginPage('en', { revoked: false, qrFailed: false, grant: 'x"><script>', fixedHost: true });
    expect(bad.html).toContain('"grant":null');
  });

  it('the page script restores the kept hash in every place it leaves', () => {
    const { html } = renderMacLoginPage('en', { revoked: false, qrFailed: false, fixedHost: true });
    expect(html).toContain('function home(){return \'/\'+deep(kept);}');
    expect(html).not.toContain("location.replace('/')");
    expect((html.match(/location\.replace\(home\(\)\)/g) ?? []).length).toBe(4);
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

const L = await import('../../dashboard/src/lib/phoneDeepLink.js');
describe('a Home Screen widget\'s tap lands on its widget (owner 2026-12-12)', () => {
  it('parses only the full pattern', () => {
    expect(L.parseDeepLink('#widgets/w/0123456789abcdef/kilo')).toEqual({ kind: 'widget', key: '0123456789abcdef', id: 'kilo' });
    expect(L.parseDeepLink('#widgets/w/0123456789abcdef/')).toEqual({ kind: 'widget', key: '0123456789abcdef', id: '' });
    for (const h of ['#widgets/w/0123456789abcdef', '#widgets/w/0123456789abcde/kilo', '#widgets/w/0123456789abcdef/kilo/x', '#widgets/w/0123456789abcdef/1x']) {
      expect(L.parseDeepLink(h), h).toBeNull();
    }
  });
  it('opens that widget once the Mac answered; a saved board waits; a failed read or a miss opens nothing', () => {
    const items = [{ key: 'aaaaaaaaaaaaaaaa', id: 'now' }, { key: '0123456789abcdef', id: 'bugun' }, { key: '0123456789abcdef', id: 'kilo' }];
    const link = { kind: 'widget' as const, key: '0123456789abcdef', id: 'kilo' };
    expect(L.widgetLinkStep(link, items, 'saved')).toEqual({ open: null, done: false });
    expect(L.widgetLinkStep(link, items, 'live')).toEqual({ open: items[2], done: true });
    expect(L.widgetLinkStep({ ...link, id: '' }, items, 'live')).toEqual({ open: items[1], done: true });
    expect(L.widgetLinkStep({ ...link, id: 'seri' }, items, 'live')).toEqual({ open: null, done: true });
    expect(L.widgetLinkStep(link, items, 'failed')).toEqual({ open: null, done: true });
  });
  it('no saved board and a failed read: the link ends now, never fires later', () => {
    expect(L.widgetLinkStep({ kind: 'widget' as const, key: '0123456789abcdef', id: 'kilo' }, null, 'failed')).toEqual({ open: null, done: true });
  });
  it('never opens a widget whose declaration changed: its consent stays a tap on the page', () => {
    const items = [{ key: '0123456789abcdef', id: 'kilo', state: 'changed' }];
    expect(L.widgetLinkStep({ kind: 'widget' as const, key: '0123456789abcdef', id: 'kilo' }, items, 'live')).toEqual({ open: null, done: true });
  });
});

describe('the widget menu closes without a jump (review r1: close-motion-ends-in-pop)', () => {
  it('the cell under the fading copy cross-fades back to full over the same fade token (200 ms)', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../../dashboard/src/components/phone/phoneWidgets.css', import.meta.url), 'utf-8');
    expect(css).toMatch(/\.pg-wd-cell\[data-lifted='out'\] \{[^}]*opacity: 1;[^}]*opacity var\(--pg-dur-fade\)/);
    expect(css).toMatch(/\.pg-wd-layer\[data-out\] \.pg-wd-lifted \{ animation: pg-wd-settle var\(--pg-dur-fade\)/);
    const src = readFileSync(new URL('../../dashboard/src/components/phone/PhoneWidgets.tsx', import.meta.url), 'utf-8');
    expect(src).toContain("(menuOut ? 'out' : 'true')");
    expect(src).toContain('export const WIDGET_MENU_OUT_MS = 200;');
  });
});

describe('the widget hold answers at once and the dim closes (owner 2026-12-20)', () => {
  it('holds 400 ms, sinks under the finger meanwhile, and the lift rises from the sink', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../dashboard/src/components/phone/PhoneWidgets.tsx', import.meta.url), 'utf-8');
    expect(src).toContain('export const WIDGET_HOLD_MS = 400;');
    expect(src).toContain("el.dataset.pressing = '';");
    expect(src).toMatch(/delete press\.current\.el\.dataset\.pressing/);
    const css = readFileSync(new URL('../../dashboard/src/components/phone/phoneWidgets.css', import.meta.url), 'utf-8');
    expect(css).toMatch(/\.pg-wd-cell\[data-pressing\] \{ transform: scale\(0\.95\);/);
    expect(css).toMatch(/@keyframes pg-wd-lift \{ from \{ transform: scale\(0\.95\); \}/);
  });
  it('the full-width stack over the dim takes no tap; only the menu does', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../../dashboard/src/components/phone/phoneWidgets.css', import.meta.url), 'utf-8');
    expect(css).toMatch(/\.pg-wd-menu-stack \{[^}]*pointer-events: none;/);
    expect(css).toMatch(/\.pg-wd-layer:not\(\[data-out\]\) \.pg-wd-menu-stack > \.pg-wd-menu \{ pointer-events: auto; \}/);
    expect(css).toMatch(/\.pg-wd-layer\[data-out\] \{ pointer-events: none; \}/);
  });
});

describe('restingRect: the lifted copy is built at the widget\'s real size (review r1)', () => {
  it('takes the sink\'s scale back out about the centre', async () => {
    const { restingRect } = await import('../../dashboard/src/components/phone/PhoneWidgets.tsx');
    const el = {
      offsetWidth: 200, offsetHeight: 100,
      getBoundingClientRect: () => ({ left: 15, top: 52.5, width: 190, height: 95 }),
    } as unknown as HTMLElement;
    const r = restingRect(el);
    expect(r).toEqual({ left: 10, top: 50, width: 200, height: 100 });
  });
});
