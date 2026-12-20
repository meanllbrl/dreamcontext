/**
 * The phone's glass home (plan pwa-liquid-glass W2 lane A, criteria 1, 3, 11, 15): the order
 * (newest activity first), the strip's waiting counts, the tab switch, the pen per tab (D9), the
 * swipe Close only on rows this phone holds as tabs (D10), loading never drawn as empty, and the
 * window draws no title bar and no bottom bar at `phone`/`tablet-portrait`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const S = vi.hoisted(() => ({ link: { state: null as unknown, reachable: false }, apps: undefined as unknown }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: 'en', setLocale: () => {} }), useOwnerCardT: () => t };
});
vi.mock('../../dashboard/src/context/ThemeContext.js', () => ({ useTheme: () => ({ theme: 'system', resolved: 'light', setTheme: () => {} }) }));
vi.mock('../../dashboard/src/components/handsfree/phone/phoneState.js', () => ({
  usePhoneLink: () => S.link,
  handOffToOffPage: vi.fn(),
}));
vi.mock('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js', async (orig) => ({
  ...(await orig<object>()),
  useQuery: () => ({ data: S.apps, error: null, isLoading: false, refetch: async () => {} }),
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}));
vi.mock('../../dashboard/src/hooks/useThreads.js', () => ({ useThreadsUnread: () => ({ count: 4, priority: false }) }));
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({
  phoneAllows: () => true,
  isMacPhoneSurface: () => true,
  isPhoneSurface: () => true,
}));

const store = new Map<string, string>();
(globalThis as { sessionStorage?: unknown }).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

const { PhoneHome, penProject, stripStep, rowIntent, STRIP_ALL, tabPageOffset } = await import('../../dashboard/src/components/phone/PhoneHome.js');
const { rowTimeLabel } = await import('../../dashboard/src/components/phone/PhoneChatList.js');
const { phoneAppsOf } = await import('../../dashboard/src/components/phone/PhoneApps.js');
const { homeRows } = await import('../../dashboard/src/components/sleepy/phoneHome.js');

const live = (conversationId: string, vault: string, state: 'idle' | 'working' | 'asking', updatedAt: number) => ({
  conversationId, vault, title: conversationId, busy: state === 'working', state, lastLine: `${conversationId} said`, updatedAt,
});
const LIVE = { chats: [live('old', 'acme', 'idle', 100), live('new', 'beta', 'asking', 900), live('mid', 'acme', 'working', 500)], draining: [] };
const TABS = [{ id: 't1', paneId: 'p1', title: 'My tab', attention: false, info: { kind: 'ready', label: 'ready' } }] as never[];
const rows = homeRows({ vault: 'acme', tabs: TABS, projects: ['acme', 'beta'], live: LIVE as never });
const chats = (over: Record<string, unknown> = {}) => ({ rows, liveAnswered: true, hiddenIds: new Set<string>(), ...over });

const render = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(PhoneHome, {
  chats: chats() as never, live: LIVE as never, projects: ['acme', 'beta'], layout: 'phone', readVault: 'acme', onIntent: () => {}, now: 1_000, ...props,
} as never));

beforeEach(() => { store.clear(); S.link = { state: null, reachable: false }; S.apps = undefined; });

describe('the All list (pwa-02, D6)', () => {
  it('lists every chosen project newest activity first, the undated tab last, a project beside each title', () => {
    const html = render();
    const at = (k: string) => html.indexOf(`data-testid="pg-row-${k}"`);
    expect(at('beta:mac:new')).toBeGreaterThan(-1);
    expect(at('beta:mac:new')).toBeLessThan(at('acme:mac:mid'));
    expect(at('acme:mac:mid')).toBeLessThan(at('acme:mac:old'));
    expect(at('acme:mac:old')).toBeLessThan(at('acme:tab:t1'));
    expect(html).toContain('class="pg-chat-row-p">beta</span>');
    expect(html).toContain('phone.row.asking');
  });

  it('the strip: All first, then each project with its waiting count; zero draws nothing', () => {
    const html = render();
    expect(html.indexOf('phone.strip.all')).toBeLessThan(html.indexOf('>acme<'));
    expect(html).toMatch(/data-key="beta"[^>]*>.*?<span class="pg-filter-chip-n">1<\/span>/);
    expect(html).not.toMatch(/data-key="acme"[^>]*><span class="pg-filter-chip-l">acme<\/span><span class="pg-filter-chip-n">/);
  });

  /** One page of the pager (owner 2026-12-06: every strip item is a page, side by side). */
  const pageOf = (html: string, key: string) => {
    const at = html.indexOf(`data-page="${key}"`);
    expect(at).toBeGreaterThan(-1);
    const next = html.indexOf('data-page="', at + 1);
    return html.slice(at, next < 0 ? undefined : next);
  };

  it('a project tab shows only that project\'s rows and no project label', () => {
    store.set('dc-phone-strip', 'acme');
    const page = pageOf(render(), 'acme');
    expect(page).not.toContain('pg-row-beta:mac:new');
    expect(page).toContain('pg-row-acme:mac:mid');
    expect(page).not.toContain('pg-chat-row-p');
  });

  it('every strip item is a page of one scroll-snap pager, none rebuilt on a switch', () => {
    const html = render();
    expect(html).toContain('data-testid="pg-pager"');
    expect(html).toContain('data-page="*all"');
    expect(html).toContain('data-page="acme"');
    // The All page carries project labels; a project page never does.
    expect(pageOf(html, '*all')).toContain('pg-chat-row-p');
    expect(pageOf(html, 'acme')).not.toContain('pg-chat-row-p');
  });

  it('only a tab this phone holds can show Close (D10, a long press)', () => {
    const page = pageOf(render(), '*all');
    const closes = page.match(/class="pg-chat-row-close"/g) ?? [];
    expect(closes).toHaveLength(1);
    expect(page).toMatch(/data-testid="pg-row-acme:tab:t1"><button type="button" class="pg-chat-row-close"/);
  });

  it('before the live read answers: skeleton rows, never the empty state', () => {
    const html = render({ chats: chats({ rows: [], liveAnswered: false }) });
    expect(html).toContain('pg-list-loading');
    expect(html).not.toContain('pg-list-empty');
    expect(render({ chats: chats({ rows: [], liveAnswered: true }) })).toContain('pg-list-empty');
  });

  it('two tabs only: Chats (with the waiting total) and Apps; no title bar inside', () => {
    const html = render();
    expect(html).toContain('data-testid="pg-tab-chats"');
    expect(html).toContain('data-testid="pg-tab-apps"');
    expect(html).toMatch(/pg-tab-chats.*?<b class="pg-tab-item-n">1<\/b>/);
    expect(html).not.toMatch(/Tasks|Roadmap|ns-titlebar|ns-rail/);
  });
});

describe('the sliding tab deck (owner 2026-12-11)', () => {
  it('a page sits left of the selected tab, right of it, or on screen', () => {
    expect(tabPageOffset('chats', 'chats')).toBe(0);
    expect(tabPageOffset('widgets', 'chats')).toBe(1);
    expect(tabPageOffset('apps', 'chats')).toBe(2);
    expect(tabPageOffset('chats', 'apps')).toBe(-2);
  });

  it('Chats on screen; the Widgets and Apps pages wait to its right, inert and not built before their first visit', () => {
    const html = render();
    expect(html).toMatch(/<section class="pg-tab-page" data-page="chats" data-on="true" style="--pg-tab-off:0">/);
    expect(html).toMatch(/<section class="pg-tab-page" data-page="widgets" aria-hidden="true" inert="" style="--pg-tab-off:1"><\/section>/);
    expect(html).toMatch(/<section class="pg-tab-page" data-page="apps" aria-hidden="true" inert="" style="--pg-tab-off:2"><\/section>/);
  });

  it('opened on Apps: Apps on screen, Chats kept built one page to the left', () => {
    store.set('dc-phone-tab', 'apps');
    S.apps = { apps: [] };
    const html = render();
    expect(html).toMatch(/data-page="chats" aria-hidden="true" inert="" style="--pg-tab-off:-2">.*data-testid="pg-pager"/s);
    expect(html).toMatch(/data-page="apps" data-on="true" style="--pg-tab-off:0"><div class="pg-home-scroll">/);
  });
});

describe('Threads in the tab bar (owner 8 Dec)', () => {
  it('with Threads: a third tab after Apps carrying the unread count; no Threads row above the list', () => {
    const html = render({ onThreads: () => {} });
    expect(html).toMatch(/pg-tab-chats[\s\S]*pg-tab-apps[\s\S]*pg-tab-threads/);
    expect(html).toMatch(/data-testid="pg-tab-threads"[^>]*>[\s\S]*?<b class="pg-tab-item-n">4<\/b>[\s\S]*?threads\.row/);
    expect(html).not.toContain('pg-threads-entry');
  });
  it('without Threads: Chats and Apps only', () => {
    expect(render()).not.toContain('pg-tab-threads');
  });
});

describe('Threads is a tab page on the phone (owner 12 Dec, Slack\'s way: the bar stays)', () => {
  const threads = (over: Record<string, unknown> = {}) => ({ page: createElement('div', { id: 'th-page' }), ask: 0, inside: false, onOn: () => {}, ...over });
  it('its page waits right of Apps, covering the header, inert until its tab is chosen', () => {
    expect(tabPageOffset('threads', 'chats')).toBe(3);
    expect(tabPageOffset('apps', 'threads')).toBe(-1);
    const html = render({ onThreads: () => {}, threads: threads() });
    expect(html).toMatch(/<section class="pg-tab-page pg-tab-page--cover" data-page="threads" aria-hidden="true" inert="" style="--pg-tab-off:3"><div id="th-page"><\/div><\/section>/);
  });
  it('a reload never lands on Threads (its window mounts at its first open)', () => {
    store.set('dc-phone-tab', 'threads');
    const html = render({ onThreads: () => {}, threads: threads() });
    expect(html).toMatch(/data-page="chats" data-on="true"/);
  });
  it('the bar marks Threads selected on its tab, and steps away inside a thread', async () => {
    const { PhoneTabBar } = await import('../../dashboard/src/components/phone/glass/PhoneTabBar.js');
    const bar = (away: boolean) => renderToStaticMarkup(createElement(PhoneTabBar, {
      tab: 'threads', onTab: () => {}, waiting: 0, away,
      labels: { chats: 'Chats', widgets: 'Widgets', apps: 'Apps', bar: 'Tabs' },
      threads: { label: 'Threads', count: 0, aria: 'Threads', onOpen: () => {} },
    }));
    expect(bar(false)).toMatch(/aria-selected="true" aria-label="Threads" class="pg-tab-item pg-tab-item--on" data-testid="pg-tab-threads"/);
    expect(bar(false)).not.toContain('data-away');
    expect(bar(true)).toMatch(/<nav class="pg-tab-bar" aria-label="Tabs" data-away="true" inert="">/);
  });
});

describe('the pen (D9) and the intents (D2)', () => {
  it('a project tab: that project; All: the last opened, else the first chosen', () => {
    expect(penProject('beta', 'acme', ['acme', 'beta'])).toBe('beta');
    expect(penProject(STRIP_ALL, 'beta', ['acme', 'beta'])).toBe('beta');
    expect(penProject(STRIP_ALL, 'gone', ['acme', 'beta'])).toBe('acme');
    expect(penProject(STRIP_ALL, null, [])).toBeNull();
  });

  it('the pen shows on Chats only', () => {
    expect(render()).toContain('data-testid="pg-pen"');
    store.set('dc-phone-tab', 'apps');
    expect(render()).not.toContain('data-testid="pg-pen"');
  });

  it('a member row opens its stage, every other row open-chat', () => {
    const member = { kind: 'member', key: 'member:acme:atlas', vault: 'acme', slug: 'atlas', name: 'Atlas', line: '', updatedAt: null, unread: 0, state: 'idle', section: 'idle' } as const;
    expect(rowIntent(member)).toEqual({ kind: 'member', slug: 'atlas', title: 'Atlas' });
    expect(rowIntent(rows[0])).toEqual({ kind: 'open-chat', row: rows[0] });
  });

  it('a sideways swipe steps the strip and stops at either end', () => {
    const keys = [STRIP_ALL, 'acme', 'beta'];
    expect(stripStep(keys, STRIP_ALL, 1)).toBe('acme');
    expect(stripStep(keys, 'beta', 1)).toBeNull();
    expect(stripStep(keys, 'acme', -1)).toBe(STRIP_ALL);
  });
});

describe('Apps (pwa-06, D18)', () => {
  const app = (over: Record<string, unknown>) => ({ slug: 's', hash: Math.random().toString(16).slice(2), name: 'Funnel desk', vault: 'acme', projectName: 'acme', state: 'running', ...over });

  it('the chosen projects\' Apps, the strip\'s project, the search by name; never an orphan', () => {
    const list = [app({ name: 'Funnel desk' }), app({ name: 'Load monitor', vault: 'beta' }), app({ name: 'Old', vault: 'gone' }), app({ name: 'Orphan', orphan: true })] as never[];
    expect(phoneAppsOf(list, { projects: ['acme', 'beta'], vault: null, query: '' }).map((a) => a.name)).toEqual(['Funnel desk', 'Load monitor']);
    expect(phoneAppsOf(list, { projects: ['acme', 'beta'], vault: 'beta', query: '' }).map((a) => a.name)).toEqual(['Load monitor']);
    expect(phoneAppsOf(list, { projects: ['acme', 'beta'], vault: null, query: 'fun' }).map((a) => a.name)).toEqual(['Funnel desk']);
  });

  it('the tab shows the Mac tiles with ⋯ and Open on the phone', () => {
    store.set('dc-phone-tab', 'apps');
    S.apps = { apps: [app({ phone: { canOpen: true } })] };
    const html = render();
    expect(html).toContain('data-testid="pg-apps"');
    expect(html).toContain('class="app-tile"');
    expect(html).toContain('data-testid="app-phone-more"');
    expect(html).toContain('data-testid="app-phone-open"');
  });

  it('asleep: the tiles stay and say they open when the Mac wakes', () => {
    store.set('dc-phone-tab', 'apps');
    S.apps = { apps: [app({ phone: { canOpen: true } })] };
    S.link = { state: { battery: { percent: 80, charging: true }, sleepAllowed: false, thermal: { state: null, slowed: 0 }, bagMode: false, startedAt: null, fixedHost: true, wake: true }, reachable: false };
    const html = render();
    expect(html).toContain('phone.apps.asleep');
    expect(html).toContain('phone.notice.asleepTitle');
  });
});

describe('the row time', () => {
  const day = new Date(2026, 11, 4, 15, 30).getTime();
  it('HH:MM today, the word for yesterday, else a date', () => {
    expect(rowTimeLabel(new Date(2026, 11, 4, 9, 5).getTime(), day, 'Yesterday')).toBe('09:05');
    expect(rowTimeLabel(new Date(2026, 11, 3, 22, 0).getTime(), day, 'Yesterday')).toBe('Yesterday');
    expect(rowTimeLabel(null, day, 'Yesterday')).toBe('');
    expect(rowTimeLabel(new Date(2026, 10, 1).getTime(), day, 'Yesterday')).not.toBe('');
  });
});

describe('the window at phone and tablet-portrait (D2, criterion 15)', () => {
  const src = readFileSync(join(__dirname, '../../dashboard/src/components/layout/WindowChrome.tsx'), 'utf8');
  it('draws no title bar, no rail slot (the bottom bar) and no drawer under the glass face', () => {
    expect(src).toContain('{!glass && <Part of="deskChrome" render={({ TitleBar }) => <TitleBar');
    expect(src).toContain('{deviceShell && !glass && <div className="ns-rail-slot"');
    expect(src).toContain('{!glass && (drawerVisible || drawerGhost) && (');
    // Kept mounted under the chat; on screen only while `homeShown` (owner 2026-12-06).
    expect(src).toContain('const homeShown = glass && (homeDocked || drawerVisible);');
    expect(src).toMatch(/\{glass && \(\s*<div className="pg-home-host"[^>]*data-shown=\{homeShown/);
  });
  it('is the one writer of body[data-phone-glass], removed at the desktop', () => {
    expect(src).toContain('document.body.dataset.phoneGlass = glassAttr;');
    expect(src).toContain('delete document.body.dataset.phoneGlass;');
  });
});
