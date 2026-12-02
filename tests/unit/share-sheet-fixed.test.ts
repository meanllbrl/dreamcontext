/**
 * app-sabit-pwa L3 (approved drawing panels A and B): a fixed App link on the owner's sheet. The
 * Kalıcı chip, the quick-link reason when there is no permanent address, the device list with
 * Çıkar, Linki yenile, "Şifre ayarlı · Değiştir" after a restart, the closed face with Linki aç,
 * and the model behind them. Rendered with the real sheet; i18n keys stand in for the words.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { QueryClient, QueryClientProvider } from '../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js';

const rows = vi.hoisted(() => ({ data: [] as unknown[] }));
const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body: unknown }> }));

vi.mock('../../dashboard/src/lib/sharesApi.js', async (orig) => ({
  ...(await orig<object>()),
  useLiveShares: () => ({ data: rows.data }),
  useRefreshShares: () => () => {},
  useEdgeStatus: () => ({ data: undefined }),
}));
vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en', setLocale: () => {} }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/components/apps/Sheet.js', async () => {
  const React = await import('../../dashboard/node_modules/react/index.js');
  return {
    useShareT: () => (k: string) => k,
    Sheet: ({ title, children, foot }: { title: string; children: unknown; foot?: unknown }) => React.createElement('div', { 'data-sheet': '', 'data-title': title }, children as never, foot as never),
  };
});

const { ShareSheet } = await import('../../dashboard/src/components/shares/ShareSheet.js');
const model = await import('../../dashboard/src/components/shares/shareSheetModel.js');
const api = await import('../../dashboard/src/lib/sharesApi.js');
import type { LiveShare } from '../../dashboard/src/lib/sharesApi.js';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const row = (over: Partial<LiveShare> = {}): LiveShare => ({
  id: 's1', kind: 'app', vault: 'northwind', slug: 'funnel', name: 'Funnel Masası', state: 'open', stage: null,
  people: 1, guests: [], access: 'edit', password: true, passwordShown: true, fixed: true, ai: false, openedAt: '2026-12-03T10:00:00.000Z', ...over,
});
const devices = [
  { chain: 'c-old', label: 'Mac Safari · ilk 28 Kas', lastSeen: '2026-11-28T09:00:00.000Z' },
  { chain: 'c-now', label: 'iPhone · ilk 3 Ara · ana ekranda', lastSeen: new Date(Date.now() - 10_000).toISOString() },
];

function render(share: LiveShare | null, props: Record<string, unknown> = {}): string {
  rows.data = share ? [share] : [];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(ShareSheet, {
    kind: 'app', vault: 'northwind', slug: 'funnel', name: 'Funnel Masası', onClose: () => {}, agent: null, settingsLine: null, stopped: false, ...props,
  }) as never));
}

describe('a fixed App link on the sheet (drawing A)', () => {
  it('shows the Kalıcı chip and the fixed lines, never the quick-link reason', () => {
    const html = render(row());
    expect(html).toContain('data-testid="live-share-fixed"');
    expect(html).toContain('liveShare.fixed.chip');
    expect(html).toContain('liveShare.fixed.sub');
    expect(html).toContain('liveShare.fixed.lid');
    expect(html).not.toContain('liveShare.fixed.quickReason');
    expect(html).not.toContain('liveShare.open.sub');
  });

  it('lists each device that came back, the newest first, each with Çıkar; the one on it now has the green dot', () => {
    const html = render(row({ guests: devices }));
    expect(html).toContain('liveShare.devices.title');
    const labels = [...html.matchAll(/class="live-dev__name">([^<]*)</g)].map((m) => m[1]);
    expect(labels).toEqual(['iPhone · ilk 3 Ara · ana ekranda', 'Mac Safari · ilk 28 Kas']);
    expect(html.match(/liveShare\.devices\.remove</g)).toHaveLength(2);
    expect(html).toContain('liveShare.devices.now');
    const dots = [...html.matchAll(/<li class="live-dev__row"><span class="([^"]*)"/g)].map((m) => m[1]);
    expect(dots).toEqual(['live-share__dot', 'live-share__dot live-share__dot--idle']);
    // The connected count is the people number; device rows are never read as guest names.
    expect(html).toContain('liveShare.people.now');
    expect(html).not.toContain('liveShare.people.nowNames');
  });

  it('with no device yet says so instead of an empty box', () => {
    const html = render(row({ guests: [] }));
    expect(html).toContain('data-testid="live-share-devices-none"');
    expect(html).not.toContain('class="live-dev"');
  });

  it('offers Linki yenile beside Linki kapat', () => {
    const html = render(row());
    expect(html).toMatch(/data-testid="live-share-renew"[^>]*>liveShare\.renew<\/button><button[^>]*>liveShare\.closeLink</);
  });

  it('after a restart the password reads "Şifre ayarlı" with Değiştir and the stays-in line', () => {
    const html = render(row({ passwordShown: false }));
    expect(html).toContain('data-testid="live-share-pw-set"');
    expect(html).toContain('liveShare.fixed.pwSet');
    expect(html).toContain('liveShare.fixed.pwChange');
    expect(html).toContain('liveShare.fixed.pwKeeps');
    expect(html).not.toContain('id="live-share-pass"');
  });

  it('while the password is in memory it shows its field with Kopyala', () => {
    const html = render(row({ passwordShown: true }));
    expect(html).toContain('id="live-share-pass"');
    expect(html).not.toContain('liveShare.fixed.pwSet');
  });

  it('says his phone gets the same narrowing at Yalnız görüntüleme (D12)', () => {
    expect(render(row({ access: 'view' }))).toContain('data-testid="live-share-phone-narrowed"');
    expect(render(row({ access: 'edit' }))).not.toContain('data-testid="live-share-phone-narrowed"');
    expect(render(row({ access: 'edit', ai: false }), { agent: 'atlas' })).toContain('data-testid="live-share-phone-narrowed"');
    expect(render(row({ access: 'edit', ai: true }), { agent: 'atlas' })).not.toContain('data-testid="live-share-phone-narrowed"');
  });
});

describe('no permanent address (D13) and a board', () => {
  it('a quick App link carries the one-line reason, no chip, no device list, no Linki yenile', () => {
    const html = render(row({ fixed: false, guests: [] }));
    expect(html).toContain('data-testid="live-share-notice-quickReason"');
    expect(html).not.toContain('data-testid="live-share-fixed"');
    expect(html).not.toContain('liveShare.devices.title');
    expect(html).not.toContain('data-testid="live-share-renew"');
    expect(html).toContain('liveShare.open.sub');
    expect(html).toContain('liveShare.lid');
  });

  it('a board link never says it has no permanent address, and its guest names still show', () => {
    const html = render(row({ kind: 'board', slug: 'launch', fixed: undefined, guests: ['Ayşe'], people: 1, access: 'view' }), { kind: 'board', slug: 'launch' });
    expect(html).not.toContain('liveShare.fixed.quickReason');
    expect(html).toContain('liveShare.people.nowNames');
  });
});

describe('a closed fixed link (drawing B, below)', () => {
  it('has its own title and line, Linki yenile and Linki aç', () => {
    const html = render(row({ state: 'closed' }));
    expect(html).toContain('data-title="liveShare.titleClosed"');
    expect(html).toContain('liveShare.closed.sub');
    expect(html).toContain('data-testid="live-share-renew"');
    expect(html).toMatch(/<button[^>]*class="app-card__launch"[^>]*>liveShare\.open<\/button>/);
    expect(html).not.toContain('id="live-share-link"');
  });

  it('a stopped App cannot be opened again until it runs', () => {
    const html = render(row({ state: 'closed' }), { stopped: true });
    expect(html).toMatch(/<button[^>]*class="app-card__launch"[^>]*disabled=""[^>]*>liveShare\.open<\/button>/);
    expect(html).toContain('liveShare.stopped');
  });
});

describe('the fixed-link model', () => {
  it('the closed face, and a closed link is not counted by the pill', () => {
    expect(model.sheetPhase(row({ state: 'closed' }))).toBe('closed');
    expect(model.pillState([row({ state: 'closed' })])).toBeNull();
    expect(model.pillState([row({ state: 'closed' }), row({ id: 's2', state: 'open' })])).toEqual({ count: 1, bad: false });
  });

  it('isFixed and quickReasonShown read only an explicit flag', () => {
    expect(model.isFixed(row({ fixed: true }))).toBe(true);
    expect(model.isFixed(row({ fixed: undefined }))).toBe(false);
    expect(model.quickReasonShown(row({ fixed: false }))).toBe(true);
    expect(model.quickReasonShown(row({ fixed: undefined }))).toBe(false);
    expect(model.quickReasonShown(row({ kind: 'board', fixed: false }))).toBe(false);
  });

  it('passwordFace: none, shown while in memory or on its way, set after a restart', () => {
    expect(model.passwordFace(row({ password: false }), undefined)).toBe('none');
    expect(model.passwordFace(row({ passwordShown: true }), undefined)).toBe('shown');
    expect(model.passwordFace(row({ passwordShown: false }), undefined)).toBe('set');
    expect(model.passwordFace(row({ passwordShown: false }), 'zeytin-ayna-41')).toBe('shown');
  });

  it('shareDevices keeps only well-formed devices, newest first; board names are not devices', () => {
    const got = model.shareDevices(row({ guests: ['Ayşe', { chain: '', label: 'x', lastSeen: '' }, { chain: 'a', label: 'A', lastSeen: '2026-12-01T00:00:00Z' }, { chain: 'b', label: 'B', lastSeen: '2026-12-02T00:00:00Z' }] as never }));
    expect(got.map((d) => d.chain)).toEqual(['b', 'a']);
    expect(model.connectedNames(row({ guests: devices, people: 2 }), (n) => n)).toBe('+2');
  });

  it('deviceSeen: now within two minutes, then today, yesterday or earlier', () => {
    expect(model.deviceSeen(new Date(NOW - 60_000).toISOString(), NOW).when).toBe('now');
    expect(model.deviceSeen(new Date(NOW - model.DEVICE_NOW_MS - 1).toISOString(), NOW).when).toBe('today');
    const y = new Date(NOW); y.setDate(y.getDate() - 1); y.setHours(18, 20, 0, 0);
    expect(model.deviceSeen(y.toISOString(), NOW)).toEqual({ when: 'yesterday', time: '18:20' });
    expect(model.deviceSeen('2026-11-28T09:00:00.000Z', NOW).when).toBe('earlier');
  });

  it('phoneNarrowed only for a fixed link', () => {
    expect(model.phoneNarrowed(row({ fixed: false }), 'view', false)).toBe(false);
    expect(model.phoneNarrowed(row({ fixed: true }), 'view', false)).toBe(true);
  });
});

describe('the C7 calls', () => {
  const fakeApi = (answer: (path: string) => unknown) => ({
    ownerPost: async (path: string, body: unknown) => { calls.list.push({ path, body }); return answer(path); },
  }) as never;

  it('renew, revoke and password go to their owner routes with the id and chain encoded', async () => {
    calls.list.length = 0;
    expect(await api.renewLiveShare(fakeApi(() => ({ link: 'https://k7m2q6xw4b-r4tq7mza.dreamcontext.app/k/new' })), 's/1')).toEqual({ link: 'https://k7m2q6xw4b-r4tq7mza.dreamcontext.app/k/new' });
    await api.revokeShareDevice(fakeApi(() => ({})), 's1', 'c/1');
    await api.changeSharePassword(fakeApi(() => ({})), 's1', 'zeytin-ayna-41');
    expect(calls.list).toEqual([
      { path: '/shares/s%2F1/renew', body: {} },
      { path: '/shares/s1/guests/c%2F1/revoke', body: {} },
      { path: '/shares/s1/password', body: { password: 'zeytin-ayna-41' } },
    ]);
  });

  it('a 204 revoke (empty body) is a success; a refusal still throws', async () => {
    const empty = { ownerPost: async () => { throw new SyntaxError('Unexpected end of JSON input'); } } as never;
    await expect(api.revokeShareDevice(empty, 's1', 'c1')).resolves.toBeUndefined();
    const refused = { ownerPost: async () => { throw Object.assign(new Error('nope'), { status: 404, code: 'not_found' }); } } as never;
    await expect(api.revokeShareDevice(refused, 's1', 'c1')).rejects.toThrow('nope');
  });

  it('every fixed-link click is the owner\'s own (ownerPost), never a plain post', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'lib', 'sharesApi.ts'), 'utf-8');
    for (const path of ['/renew', '/revoke', '/password']) expect(src).toMatch(new RegExp(`ownerPost\\([^\\n]*${path}`));
  });
});
