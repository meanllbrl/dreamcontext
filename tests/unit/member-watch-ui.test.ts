/**
 * What a member also watches, on its Overview (plan uye-insight-izleme W2, C9; owner layout A):
 *  - the pure row state (fresh, stale, never, failed, gone, elsewhere) and the picker's rows;
 *  - the "Also watching · N" card under the goal card: value, sync line, Refresh on a stale or
 *    failed row, "no single number", "Added by <member>", another project's row named without a
 *    number, the ⋯ menu; 30 bindings all drawn (no count cap);
 *  - the empty band ("+ Watch an insight") replaces "+ Add a goal" when nothing is set;
 *  - the picker: Watch on every insight not taken, Main goal… only on a numeric one;
 *  - the phone: read-only (no + Watch, no ⋯, no Refresh).
 *
 * Rendered to static markup with the dashboard's own React, its English I18n and a seeded query
 * cache (no network).
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { watchPickable, watchRowState, type ScorecardData, type WatchRowData } from '../../dashboard/src/lib/scorecardModel.js';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v', bus: new EventTarget() }),
  emitInstance: () => {},
}));
vi.mock('../../dashboard/src/components/aiteam/RunDocumentTile.js', () => ({ RunDocumentTile: () => null }));

const { ScorecardCard, GoalForm } = await import('../../dashboard/src/components/sleepy/super/ScorecardCard.js');
const { WatchPicker } = await import('../../dashboard/src/components/sleepy/super/WatchList.js');
const { I18nProvider } = await import('../../dashboard/src/context/I18nContext.js');
const { QueryClient, QueryClientProvider } = await import('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js');

const SLUG = 'meta';
const HERE = { key: 'aaaaaaaaaaaaaaaa', vault: 'v', name: 'Sample' };
const OTHER = { key: 'bbbbbbbbbbbbbbbb', vault: 'w', name: 'Other app' };
const NOW = new Date().toISOString();
const OLD = new Date(Date.now() - 2 * 86_400_000).toISOString();

function facts(extra: Partial<Extract<WatchRowData, { here: true }>> = {}) {
  return {
    here: true as const, gone: false, numeric: true, latest: 212, unit: null, fetchedAt: NOW, freshness: 'fresh' as const, ttlMinutes: 60,
    error: null, errorAt: null, points: [{ t: '2026-12-01', v: 200 }, { t: '2026-12-02', v: 212 }], ...extra,
  };
}
function row(insight: string, title: string, extra: Partial<Extract<WatchRowData, { here: true }>> = {}, by: 'owner' | 'member' = 'owner'): WatchRowData {
  return { insight, project: HERE, title, by, at: NOW, ...facts({ title, ...extra }) } as WatchRowData;
}
const elsewhere = (insight: string, title: string): WatchRowData => ({ insight, project: OTHER, title, by: 'owner', at: NOW, here: false });

function base(watch: WatchRowData[] = [], goal = true): ScorecardData {
  return {
    card: { criteria: [], ratings: {}, checks: {}, lessons: [] },
    runs: [], nextBefore: null,
    trend: { average: null, before: null, bars: [], count: 0 },
    ownerBlockChars: 0, blockWarnChars: 4000,
    goal: goal ? { insight: 'cac', title: 'Meta CAC', project: HERE, here: true, baseline: 50.1, target: 35, latest: 41.2, unit: 'USD', points: [] } : null,
    goalRow: goal ? { insight: 'cac', project: HERE, ...facts({ title: 'Meta CAC', latest: 41.2 }) } : null,
    watch,
    candidates: [
      { slug: 'cac', title: 'Meta CAC', latest: 41.2, unit: 'USD', numeric: true },
      { slug: 'wau', title: 'Weekly active users', latest: 1240, unit: null, numeric: true },
      { slug: 'funnel', title: 'Signup funnel', latest: null, unit: null, numeric: false },
      { slug: 'customers', title: 'New customers / week', latest: 212, unit: null, numeric: true },
    ],
    phone: false,
  };
}
function render(d: ScorecardData, phone = false): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['scorecard', SLUG], d);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null,
    createElement(ScorecardCard, { slug: SLUG, variant: 'goal', phone, name: 'Meta Paid ads' }))));
}
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe('watch row model', () => {
  it('one state per row: elsewhere, gone, failed, then the Lab freshness', () => {
    expect(watchRowState(row('a', 'A'))).toBe('fresh');
    expect(watchRowState(row('a', 'A', { freshness: 'stale' }))).toBe('stale');
    expect(watchRowState(row('a', 'A', { freshness: 'never', fetchedAt: null, latest: null, numeric: false }))).toBe('never');
    expect(watchRowState(row('a', 'A', { error: 'HTTP 500', errorAt: NOW }))).toBe('failed');
    expect(watchRowState(row('a', 'A', { gone: true, error: 'x' }))).toBe('gone');
    expect(watchRowState(elsewhere('a', 'A'))).toBe('elsewhere');
  });
  it('the picker offers what is neither the goal nor watched here (another project\'s binding takes nothing)', () => {
    const d = base([row('customers', 'New customers / week'), elsewhere('wau', 'WAU there')]);
    expect(watchPickable(d.candidates, { insight: 'cac', here: true }, d.watch!).map((c) => c.slug)).toEqual(['wau', 'funnel']);
    expect(watchPickable(d.candidates, { insight: 'cac', here: false }, []).map((c) => c.slug)).toEqual(['cac', 'wau', 'funnel', 'customers']);
  });
});

describe('Also watching card', () => {
  it('rows: value, sync line, stale Refresh, failed, no single number, added by the member, another project named without a number', () => {
    const html = render(base([
      row('customers', 'New customers / week'),
      row('roas', 'ROAS (7 days)', { latest: 2.4, unit: '×', freshness: 'stale', fetchedAt: OLD }),
      row('funnel', 'Signup funnel', { numeric: false, latest: null, points: [] }, 'member'),
      row('spend', 'Ad spend / day', { error: 'HTTP 500', errorAt: NOW }),
      row('gone', 'Old card', { gone: true, numeric: false, latest: null, points: [] }),
      row('never', 'Never read', { freshness: 'never', fetchedAt: null, numeric: false, latest: null, points: [] }),
      elsewhere('mrr', 'MRR'),
    ]));
    // The goal card stays above; the watch card is its own section under it.
    expect(html.indexOf('data-testid="sc-goal-card"')).toBeLessThan(html.indexOf('data-testid="sc-watch-card"'));
    expect(html).toContain('Also watching · 7');
    expect(count(html, 'data-testid="sc-watch-row"')).toBe(7);
    expect(html).toMatch(/data-state="fresh" data-insight="customers"/);
    expect(html).toContain('>212<');
    expect(html).toMatch(/data-state="stale" data-insight="roas"/);
    expect(html).toContain('Stale · synced');
    expect(count(html, 'data-testid="sc-watch-refresh"')).toBe(2);
    expect(html).toContain('no single number');
    expect(html).toContain('Added by Meta');
    expect(count(html, 'data-testid="sc-watch-by-member"')).toBe(1);
    expect(html).toContain('Last sync failed');
    expect(html).toContain('No longer in Lab');
    expect(html).toContain('Never synced');
    expect(html).toMatch(/data-state="elsewhere" data-insight="mrr"/);
    expect(html).toContain('In Other app, not read here');
    expect(count(html, 'data-testid="sc-watch-more"')).toBe(7);
    expect(html).toContain('data-testid="sc-watch-add"');
  });
  it('no count cap: 30 bindings are all drawn', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(`i${i}`, `Insight ${i}`));
    const html = render(base(rows));
    expect(html).toContain('Also watching · 30');
    expect(count(html, 'data-testid="sc-watch-row"')).toBe(30);
  });
  it('nothing set: the one empty band replaces "+ Add a goal"', () => {
    const html = render(base([], false));
    expect(html).toContain('data-testid="sc-watch-empty-add"');
    expect(html).toContain('Watch an insight');
    expect(html).toContain('Meta can also create one and watch it itself.');
    expect(html).not.toContain('data-testid="sc-goal-add"');
    expect(html).not.toContain('data-testid="sc-goal-card"');
  });
  it('watched but no goal: the goal band still offers "+ Add a goal" above the list', () => {
    const html = render(base([row('customers', 'New customers / week')], false));
    expect(html).toContain('data-testid="sc-goal-add"');
    expect(html).toContain('Also watching · 1');
  });
  it('the phone reads only: no + Watch, no ⋯, no Refresh, and no empty band', () => {
    const html = render(base([row('roas', 'ROAS', { freshness: 'stale', fetchedAt: OLD }), row('funnel', 'Funnel', {}, 'member')]), true);
    expect(count(html, 'data-testid="sc-watch-row"')).toBe(2);
    expect(html).toContain('data-phone="true"');
    expect(html).not.toContain('data-testid="sc-watch-add"');
    expect(html).not.toContain('data-testid="sc-watch-more"');
    expect(html).not.toContain('data-testid="sc-watch-refresh"');
    expect(render(base([], false), true)).not.toContain('data-testid="sc-watch-card"');
  });
  it('the phone\'s scorecard sheet (it has no Overview) shows the watch list read-only; the Mac\'s full card does not repeat it', () => {
    const full = (phone: boolean, rows: WatchRowData[]) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
      client.setQueryData(['scorecard', SLUG], { ...base(rows), phone });
      return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null,
        createElement(ScorecardCard, { slug: SLUG, variant: 'full', phone, name: 'Meta Paid ads' }))));
    };
    const html = full(true, [row('roas', 'ROAS', { freshness: 'stale', fetchedAt: OLD }), row('funnel', 'Funnel', {}, 'member')]);
    expect(count(html, 'data-testid="sc-watch-row"')).toBe(2);
    expect(html).toContain('data-phone="true"');
    expect(html).toContain('Added by Meta');
    expect(html).not.toContain('data-testid="sc-watch-add"');
    expect(html).not.toContain('data-testid="sc-watch-more"');
    expect(html).not.toContain('data-testid="sc-watch-refresh"');
    expect(full(true, [])).not.toContain('data-testid="sc-watch-card"');
    expect(full(false, [row('roas', 'ROAS')])).not.toContain('data-testid="sc-watch-card"');
  });
});

describe('the main-goal form from the watch list', () => {
  const form = (preselect: string) => {
    const d = base();
    const ctx = { slug: SLUG, data: d, phone: false, can: () => true };
    const client = new QueryClient();
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null,
      createElement(GoalForm, { ctx, current: d.goal, preselect, lede: 'Main goal: Meta is judged against it.', onDone: () => {} }))));
  };
  it('another insight starts with empty numbers (never the current goal\'s target and start)', () => {
    const html = form('wau');
    expect(html).toMatch(/<option value="wau" selected="">/);
    expect(html).toMatch(/data-testid="sc-goal-target"[^>]*value=""|value=""[^>]*data-testid="sc-goal-target"/);
    expect(html).toMatch(/placeholder="1240"/);
    expect(html).not.toContain('value="35"');
    expect(html).not.toContain('value="50.1"');
    expect(html).toContain('Main goal: Meta is judged against it.');
  });
  it('the current goal keeps its numbers; a non-numeric insight is never offered', () => {
    const html = form('cac');
    expect(html).toContain('value="35"');
    expect(html).toContain('value="50.1"');
    expect(html).not.toContain('value="funnel"');
  });
});

describe('the picker', () => {
  it('Watch on every insight not taken; Main goal… only on a numeric one; the member can create one', () => {
    const d = base([row('customers', 'New customers / week')]);
    const client = new QueryClient();
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nProvider, null,
      createElement(WatchPicker, { slug: SLUG, data: d, canGoal: true, name: 'Meta', onGoal: () => {}, onClose: () => {} }))));
    expect(count(html, 'data-testid="sc-watch-pick"')).toBe(2);
    expect(html).toMatch(/data-insight="wau"/);
    expect(html).toMatch(/data-insight="funnel"/);
    expect(html).not.toMatch(/data-testid="sc-watch-pick" data-insight="cac"/);
    expect(count(html, 'data-testid="sc-watch-pick-watch"')).toBe(2);
    expect(count(html, 'data-testid="sc-watch-pick-goal"')).toBe(1);
    expect(html).toContain('Main goal…');
    expect(html).toContain('Meta can also create one and watch it itself.');
  });
});
