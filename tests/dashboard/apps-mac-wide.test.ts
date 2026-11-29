/**
 * apps-tek-yer criterion 8 (C3): the Mac-wide Apps page. An app of another project, shown in this
 * window, acts through ITS project (every request carries its vault) while a hand-off stays in the
 * window's; the duplicate pair draws two tiles and two sheets, each with its own project and its
 * own "Where it lives"; an orphan tile says why and does not open; the waiting count is one read
 * for the Mac. Rendered with the real components and the real English and Turkish tables.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const { STATE } = vi.hoisted(() => ({ STATE: { lang: 'en' as 'en' | 'tr' } }));

const SRC = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'context', 'I18nContext.tsx'), 'utf-8');
function lookup(lang: 'en' | 'tr', key: string): string {
  const all = [...SRC.matchAll(new RegExp(`^\\s*"${key.replace(/\./g, '\\.')}": "(.*)",$`, 'gm'))].map((m) => JSON.parse(`"${m[1]}"`) as string);
  return (lang === 'en' ? all[0] : all[1] ?? all[0]) ?? key;
}

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (key: string) => lookup(STATE.lang, key);
  return { useI18n: () => ({ locale: STATE.lang, setLocale: () => {}, t }), useOwnerCardT: () => t };
});
vi.mock('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js', async (orig) => ({
  ...(await orig<object>()),
  useQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: async () => {} }),
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}));
// The real Sheet portals into document.body; inline it for a static render.
vi.mock('../../dashboard/src/components/apps/Sheet.js', async (orig) => {
  const React = await import('../../dashboard/node_modules/react/index.js');
  return {
    ...(await orig<object>()),
    Sheet: ({ children, foot }: { children: unknown; foot?: unknown }) => React.createElement('div', { 'data-sheet': '' }, children as never, foot as never),
  };
});
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({ phoneAllows: () => true, isMacPhoneSurface: () => false, isPhoneSurface: () => false }));

const { VaultProvider, AppApiScope, useApi, useVault } = await import('../../dashboard/src/context/VaultContext.js');
const { AppTile, AppPage } = await import('../../dashboard/src/components/apps/AppCard.js');
const { APPS_WAITING_QUERY, APPS_LIST_KEY } = await import('../../dashboard/src/hooks/useAppsWaiting.js');

const bus = new EventTarget();
/** This window is gamma's; the app it shows may be any project's. */
const inWindow = (child: ReactNode, appVault?: string) => createElement(VaultProvider, { vault: 'gamma', instanceId: 'i1', isActive: true, bus, children: appVault ? createElement(AppApiScope, { vault: appVault, children: child }) : child });

const row = (over: Record<string, unknown>) => ({
  slug: 'twin', name: 'Twin', state: 'stopped', hasBackend: true, actions: [], schedules: [], mcp: [], origin: 'own', ...over,
}) as never;
const twinA = row({ hash: 'aaaaaaaaaaaaaaaa', vault: 'alpha', projectName: 'alpha', root: '/Users/x/alpha-apps/twin' });
const twinB = row({ hash: 'bbbbbbbbbbbbbbbb', vault: 'beta', projectName: 'beta', root: '/Users/x/beta-apps/twin' });

describe('an app of another project acts through its own project (D5a)', () => {
  const sent: Array<{ url: string; vault: string | null }> = [];
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    sent.length = 0;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      sent.push({ url: String(url), vault: h['X-Dreamcontext-Vault'] ?? null });
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  it("inside the app's scope every request carries the app's vault; the window keeps its own for hand-offs", async () => {
    let api: ReturnType<typeof useApi> | null = null;
    let windowVault: string | null = null;
    const Probe = () => { api = useApi(); windowVault = useVault().vault; return null; };
    renderToStaticMarkup(inWindow(createElement(Probe), 'beta'));
    expect(windowVault).toBe('gamma');
    await api!.post('/apps/twin/launch', { owner: true });
    await api!.get('/apps/twin/config');
    expect(sent.map((s) => s.vault)).toEqual(['beta', 'beta']);
    // Outside a scope: the window's project, as before.
    renderToStaticMarkup(inWindow(createElement(Probe)));
    await api!.post('/apps/x/launch', {});
    expect(sent[2].vault).toBe('gamma');
  });
});

describe('the duplicate pair and the orphan (C3)', () => {
  beforeEach(() => { STATE.lang = 'en'; });

  it("two tiles of one slug, each with its project; each sheet shows its own project and Where it lives", () => {
    const tiles = [twinA, twinB].map((a) => renderToStaticMarkup(inWindow(createElement(AppTile, { app: a, vault: (a as { vault: string }).vault, canLaunch: true, onOpen: () => {}, onChanged: () => {} }), (a as { vault: string }).vault)));
    expect(tiles[0]).toContain('<span class="app-tile__project"> · alpha</span>');
    expect(tiles[1]).toContain('<span class="app-tile__project"> · beta</span>');
    const sheets = [twinA, twinB].map((a) => renderToStaticMarkup(inWindow(createElement(AppPage, { app: a, vault: (a as { vault: string }).vault, canLaunch: true, onClose: () => {}, onChanged: () => {} }), (a as { vault: string }).vault)));
    for (const [i, p] of [[0, 'alpha'], [1, 'beta']] as const) {
      expect(sheets[i]).toContain('Where it lives');
      expect(sheets[i]).toContain(`/Users/x/${p}-apps/twin`);
      expect(sheets[i]).toContain('Every project on this Mac');
      // The Project cell of the fact strip, and the data line, name this app's project only.
      expect(sheets[i]).toMatch(new RegExp(`>${p}<`));
      expect(sheets[i]).not.toMatch(new RegExp(`>${p === 'alpha' ? 'beta' : 'alpha'}<`));
      expect(sheets[i]).toContain('Made by you');
    }
  });

  it('an orphan tile says why and does not open (Turkish too)', () => {
    const orphan = row({ slug: 'yetim', name: 'Yetim', hash: 'cccccccccccccccc', vault: 'gone', projectName: 'gone', orphan: true });
    const html = renderToStaticMarkup(inWindow(createElement(AppTile, { app: orphan, vault: 'gone', canLaunch: true, onOpen: () => {}, onChanged: () => {} }), 'gone'));
    expect(html).toContain('Its project is not on this Mac');
    expect(html).toMatch(/<button type="button" class="app-tile__btn"[^>]*disabled=""/);
    expect(html).not.toContain('app-tile__project');
    STATE.lang = 'tr';
    expect(renderToStaticMarkup(inWindow(createElement(AppTile, { app: orphan, vault: 'gone', canLaunch: true, onOpen: () => {}, onChanged: () => {} }), 'gone'))).toContain('Projesi bu Mac&#x27;te yok');
  });

  it('the list and the waiting count are one cache for the Mac, never one per window', () => {
    expect([...APPS_LIST_KEY]).toEqual(['apps', 'mac']);
    expect([...APPS_WAITING_QUERY]).toEqual(['apps-waiting', 'mac']);
    const page = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'pages', 'AppsPage.tsx'), 'utf-8');
    expect(page).not.toMatch(/\[APPS_WAITING_KEY, vault\]|\['apps', vault\]/);
    expect(page).toContain('key={a.hash}');
    expect(page).toContain('key={pageApp.hash}');
  });
});
