/**
 * Live links on the owner's screens (tunel-paylasim, review r1): every shell that draws the pill
 * gets a face that fits it (the collapsed classic sidebar gets the rail's glyph face, never the
 * text pill squeezed into 56 px), and a form opened again from anywhere (the pill's Yeniden aç,
 * a broken row) never shows less than the app page's form: the AI choice, the password choice,
 * the AI switch and the keys line all come back without the caller passing them.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { QueryClient, QueryClientProvider } from '../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js';

const rows = vi.hoisted(() => ({ data: [] as unknown[] }));
const edge = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock('../../dashboard/src/lib/sharesApi.js', () => ({
  useLiveShares: () => ({ data: rows.data }),
  useRefreshShares: () => () => {},
  LIVE_SHARES_KEY: ['live-shares'],
  openLiveShare: async () => ({}),
  closeLiveShare: async () => ({}),
  closeAllLiveShares: async () => ({}),
  revealLiveShare: async () => ({ link: '' }),
  setShareAccess: async () => ({}),
  fetchGuestChanges: async () => [],
  undoGuestRound: async () => ({ undone: 0, skipped: [], skippedLabels: [] }),
  guestChangesKey: (vault: string, slug: string) => ['guest-changes', vault, slug],
  useEdgeStatus: () => ({ data: edge.data }),
  EDGE_STATUS_KEY: ['shares-edge'],
  connectEdge: async () => edge.data,
  disconnectEdge: async () => edge.data,
}));
vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en', setLocale: () => {} }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
// The real Sheet portals into document.body; inline it for a static render.
vi.mock('../../dashboard/src/components/apps/Sheet.js', async () => {
  const React = await import('../../dashboard/node_modules/react/index.js');
  return {
    useShareT: () => (k: string) => k,
    Sheet: ({ children, foot }: { children: unknown; foot?: unknown }) => React.createElement('div', { 'data-sheet': '' }, children as never, foot as never),
  };
});

const { LiveSharesPill } = await import('../../dashboard/src/components/shares/LiveSharesPill.js');
const { ShareSheet } = await import('../../dashboard/src/components/shares/ShareSheet.js');
const { GuestChangesButton } = await import('../../dashboard/src/components/whiteboard/GuestChangesButton.js');

const row = (over: Record<string, unknown> = {}) => ({
  id: 's1', kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', state: 'open', stage: null, error: null,
  password: true, ai: true, people: 0, guests: [], access: 'view', openedAt: Date.now(), ...over,
});

function withQuery(el: unknown, seed: (qc: QueryClient) => void = () => {}): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed(qc);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el as never));
}

describe('the live links pill in every shell face', () => {
  it('the open sidebar draws the text pill', () => {
    rows.data = [row()];
    const html = renderToStaticMarkup(createElement(LiveSharesPill, { variant: 'sidebar' }));
    expect(html).toContain('class="live-pill"');
    expect(html).toContain('liveShare.pill.one');
    expect(html).not.toContain('<svg');
  });

  it('the collapsed sidebar draws the glyph face with its name in aria-label and data-tip', () => {
    rows.data = [row({ state: 'broken', error: 'tunnel_exited' })];
    const html = renderToStaticMarkup(createElement(LiveSharesPill, { variant: 'sidebar', collapsed: true }));
    expect(html).toContain('live-pill--glyph');
    expect(html).toContain('aria-label="liveShare.pill.one"');
    expect(html).toContain('data-tip="liveShare.pill.one"');
    expect(html).toContain('<svg');
    expect(html).toContain('live-share__dot--bad');
    // No visible text squeezed into the 56 px column.
    expect(html.replace(/<[^>]+>/g, '')).toBe('');
  });

  it('the new shell rail keeps its own rail button face', () => {
    rows.data = [row()];
    const html = renderToStaticMarkup(createElement(LiveSharesPill, { variant: 'rail' }));
    expect(html).toContain('ns-rail-btn live-rail');
    expect(html).toContain('data-tip="liveShare.pill.one"');
  });
});

describe('a share form opened again keeps the owner\'s choices', () => {
  const seedApp = (qc: QueryClient) => {
    qc.setQueryData(['apps', 'mac'], { apps: [{ slug: 'crm', vault: 'acme', agent: 'atlas', stoppedByOwner: false }] });
    qc.setQueryData(['app-store', 'acme', 'crm'], { can: [{ kind: 'settings', text: 'HubSpot key' }] });
  };

  it('from the pill (no app props): the AI switch, the keys line, AI on and the password on come back', () => {
    rows.data = [];
    const html = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, prior: { ai: true, password: true, access: 'edit' } }), seedApp);
    expect(html).toContain('liveShare.can.keys');
    expect(html).toContain('liveShare.ai.warn');
    const toggles = [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((m) => m[0]);
    expect(toggles).toHaveLength(2);
    expect(toggles.every((t) => /checked/.test(t))).toBe(true);
    expect(html).toContain('id="live-share-pw"');
  });

  it('a broken row\'s AI choice seeds the form\'s retry, never silently off', () => {
    rows.data = [row({ state: 'broken', error: 'tunnel_exited', ai: true, password: false, access: 'edit' })];
    const html = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {} }), seedApp);
    expect(html).toContain('liveShare.retry');
    rows.data = [];
    // The same sheet after the broken row is gone (closed), reopened from the pill with its prior.
    const again = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, prior: { ai: true, password: false, access: 'edit' } }), seedApp);
    expect(again).toContain('liveShare.ai.warn');
  });

  it('while the app facts load, Linki aç waits (the owner never confirms an incomplete form)', () => {
    rows.data = [];
    const html = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {} }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>liveShare\.open<\/button>/);
  });

  it('an app form offers Kullanabilir | Yalnız görüntüleme, a new link at Kullanabilir, and says what each does (app-link-salt-okur)', () => {
    const radios = (html: string) => [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]);
    const hint = (html: string) => /data-testid="live-share-level-hint"[^>]*>([^<]*)</.exec(html)?.[1] ?? '';
    rows.data = [];
    const form = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: 'atlas', settingsLine: null, stopped: false }));
    const r = radios(form);
    expect(r.map((x) => /value="(\w+)"/.exec(x)?.[1])).toEqual(['edit', 'view']);
    expect(r.map((x) => /checked/.test(x))).toEqual([true, false]);
    expect(form).toContain('liveShare.app.level.view');
    expect(form).toContain('liveShare.app.level.edit');
    expect(hint(form)).toBe('liveShare.app.level.hint.edit');
    // Kullanabilir: tasks are what the app's own tools may write, so the "never" line stops naming them.
    expect(form).toContain('liveShare.can.tasks');
    expect(form).toContain('liveShare.can.reads');
    expect(form).toContain('liveShare.never.brain<');
    expect(form).not.toContain('liveShare.can.keys');

    // Opened again from the pill at Yalnız görüntüleme: that level comes back. Same never/can-read lines,
    // no task-writing line, and no AI switch or warning at all (the level means "nothing changes").
    const again = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: 'atlas', settingsLine: null, stopped: false, prior: { ai: true, password: false, access: 'view' } }));
    expect(radios(again).map((x) => /checked/.test(x)).slice(0, 2)).toEqual([false, true]);
    expect(hint(again)).toBe('liveShare.app.level.hint.view');
    expect(again).toContain('liveShare.never.brain<');
    expect(again).toContain('liveShare.can.reads');
    expect(again).not.toContain('liveShare.can.tasks');
    expect(again).not.toContain('liveShare.ai.warn');
    expect(again).not.toContain('liveShare.ai<');
    const againEdit = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: 'atlas', settingsLine: null, stopped: false, prior: { ai: true, password: false, access: 'edit' } }));
    expect(againEdit).toContain('liveShare.ai.warn');
    // With AI on the backend may delete tasks too: no "can add and change tasks (never delete)" line.
    expect(againEdit).not.toContain('liveShare.can.tasks');
    expect(againEdit).toContain('liveShare.can.reads');
    expect(againEdit).toContain('liveShare.never.brain<');

    // The open link shows its own level, changeable in place.
    rows.data = [row({ state: 'open', access: 'view' })];
    const open = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: null, settingsLine: null, stopped: false }));
    expect(radios(open).map((x) => /checked/.test(x))).toEqual([false, true]);
    expect(hint(open)).toContain('liveShare.app.level.hint.view');
    expect(hint(open)).toContain('liveShare.level.live');
  });

  it('the app page passing its facts reads nothing more and opens at once', () => {
    rows.data = [];
    const html = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: null, settingsLine: null, stopped: false }));
    expect(html).toMatch(/<button[^>]*class="app-card__launch"[^>]*>liveShare\.open<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>liveShare\.open<\/button>/);
    expect(html).not.toContain('liveShare.ai');
  });
});

// wb-paylasim-yetki W1 L3 (frames s1, s2, o-menu; K1, K7, K8).
describe('a board link\'s level, its guests and their changes on the owner\'s screens', () => {
  const board = (over: Record<string, unknown> = {}) => row({ id: 'b1', kind: 'board', slug: 'launch', name: 'Launch plan', password: false, ai: false, ...over });
  const radios = (html: string) => [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]);

  it('K1: the board form shows Guests can with View selected, then Comment, then Edit; Edit adds its note', () => {
    rows.data = [];
    const html = withQuery(createElement(ShareSheet, { kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', onClose: () => {} }));
    expect(html).toContain('liveShare.guestsCan');
    const r = radios(html);
    expect(r.map((x) => /value="(\w+)"/.exec(x)?.[1])).toEqual(['view', 'comment', 'edit']);
    expect(/checked/.test(r[0])).toBe(true);
    expect(/checked/.test(r[1])).toBe(false);
    expect(/checked/.test(r[2])).toBe(false);
    expect(html).toContain('liveShare.level.hint.view');
    expect(html).not.toContain('liveShare.level.editNote');
    expect(html).toContain('liveShare.awake');
    // A link opened again keeps its level.
    const again = withQuery(createElement(ShareSheet, { kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', onClose: () => {}, prior: { ai: false, password: false, access: 'edit' } }));
    expect(/checked/.test(radios(again)[2])).toBe(true);
    expect(again).toContain('liveShare.level.hint.edit');
    expect(again).toContain('liveShare.level.editNote');
  });

  it('the board form offers the Cloudflare copy: Bağlan when not connected, the switch and account once connected; an app form has neither', () => {
    rows.data = [];
    edge.data = { connected: false, protected: true, usage: { writes: 0, day: '2026-11-27' }, pendingRevokes: [] };
    const off = withQuery(createElement(ShareSheet, { kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', onClose: () => {} }));
    expect(off).toContain('liveShare.edge.offHint');
    expect(off).toContain('data-testid="edge-connect-open"');
    expect(off).not.toContain('liveShare.edge.disconnect');
    edge.data = { connected: true, protected: true, account: { name: 'Mehmet' }, address: 'https://dreamcontext-share.dc-ab12cd.workers.dev', usage: { writes: 3, day: '2026-11-27' }, pendingRevokes: [] };
    const on = withQuery(createElement(ShareSheet, { kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', onClose: () => {} }));
    expect(on).toContain('liveShare.edge.onHint');
    expect(on).toContain('liveShare.edge.disconnect');
    expect(on).not.toContain('liveShare.edge.offHint');
    const app = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: null, settingsLine: null, stopped: false }));
    expect(app).not.toContain('liveShare.edge.');
    edge.data = undefined;
  });

  it('K1: an app\'s form offers its own two levels, never the board\'s Comment, and no board edit note (app-link-salt-okur)', () => {
    rows.data = [];
    const html = withQuery(createElement(ShareSheet, { kind: 'app', vault: 'acme', slug: 'crm', name: 'CRM', onClose: () => {}, agent: null, settingsLine: null, stopped: false }));
    expect(radios(html)).toHaveLength(2);
    expect(html).toContain('liveShare.guestsCan');
    expect(html).not.toContain('value="comment"');
    expect(html).not.toContain('liveShare.level.editNote');
  });

  it('K7 + K8: the open board link shows its level, the open round with Undo all and the guests by name with the guest label', () => {
    rows.data = [board({ access: 'edit', people: 2, guests: ['Ayşe', 'Can'] })];
    const html = withQuery(createElement(ShareSheet, { kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', onClose: () => {} }), (qc) => {
      qc.setQueryData(['guest-changes', 'acme', 'launch'], [
        { share: 'b1', round: 1, names: ['Ayşe'], count: 5, at: '2026-11-25T11:00:00.000Z', undone: true, open: true },
        { share: 'b1', round: 2, names: ['Ayşe', 'Can'], count: 14, at: '2026-11-25T11:20:00.000Z', undone: false, open: true },
      ]);
    });
    expect(/checked/.test(radios(html)[2])).toBe(true);
    expect(html).toContain('liveShare.level.live');
    expect(html).toContain('data-testid="live-share-changes"');
    expect(html).toContain('liveShare.changes.title.other');
    expect(html).toContain('liveShare.changes.undo');
    expect(html).toContain('liveShare.people.nowNames');
  });

  it('no guest change yet: no changes box', () => {
    rows.data = [board({ access: 'edit' })];
    const html = withQuery(createElement(ShareSheet, { kind: 'board', vault: 'acme', slug: 'launch', name: 'Launch plan', onClose: () => {} }), (qc) => {
      qc.setQueryData(['guest-changes', 'acme', 'launch'], []);
    });
    expect(html).not.toContain('live-share-changes');
    expect(html).toContain('liveShare.people.none');
  });

  it('the board top row offers Undo guest changes only for a closed link\'s round not undone', () => {
    const render = (rounds: unknown[]) => withQuery(createElement(GuestChangesButton, { vault: 'acme', slug: 'launch' }), (qc) => {
      qc.setQueryData(['guest-changes', 'acme', 'launch'], rounds);
    });
    const base = { share: 'b1', round: 1, names: ['Ayşe'], count: 3, at: '2026-11-25T11:00:00.000Z' };
    expect(render([{ ...base, undone: false, open: true }])).toBe('');
    expect(render([{ ...base, undone: true, open: false }])).toBe('');
    const html = render([{ ...base, undone: false, open: false }]);
    expect(html).toContain('data-testid="wb-guest-undo"');
    expect(html).toContain('whiteboard.guestUndo.button');
  });

  it('K8: every owner surface that lists guest names labels each one (sheet, pill, the top row\'s rounds); no bare join', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['components/shares/ShareSheet.tsx', 'components/shares/LiveSharesPill.tsx', 'components/whiteboard/GuestChangesButton.tsx']) {
      const src = readFileSync(new URL(`../../dashboard/src/${f}`, import.meta.url), 'utf8');
      expect(src, f).toContain("'liveShare.guestLabel'");
      expect(src, f).not.toMatch(/(names|guests)\.join\(/);
    }
  });
});
