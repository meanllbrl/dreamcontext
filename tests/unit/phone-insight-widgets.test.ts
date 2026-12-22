/**
 * Insight widgets on the phone (insight-widget W2: IW-AC6, IW-AC7, IW-AC11, IW-AC12): the faces
 * per size and state with their ↻, the ↻'s request and result lines (one in flight), the tap
 * sheet's meaning, the picker's search and sections, the deep link and its cooldown, and the
 * sign-in page keeping only a whitelisted hash.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const S = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: 'tr', setLocale: () => {} }), useOwnerCardT: () => t };
});
vi.mock('../../dashboard/src/context/ThemeContext.js', () => ({ useTheme: () => ({ theme: 'system', resolved: 'dark', setTheme: () => {} }) }));
vi.mock('../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js', async (orig) => ({
  ...(await orig<object>()),
  useQuery: () => ({ data: S.data, error: null, isLoading: false, refetch: async () => {} }),
  useQueryClient: () => ({ invalidateQueries: async () => {}, setQueryData: () => {}, getQueryData: () => undefined }),
}));
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({ phoneAllows: () => true, isMacPhoneSurface: () => true, isPhoneSurface: () => true }));

const store = new Map<string, string>();
(globalThis as { sessionStorage?: unknown }).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

const W = await import('../../dashboard/src/components/phone/PhoneWidgets.js');
const F = await import('../../dashboard/src/components/phone/PhoneInsightFace.js');
const R = await import('../../dashboard/src/components/phone/InsightRefreshButton.js');
const P = await import('../../dashboard/src/components/phone/PhoneInsightPicker.js');
const SH = await import('../../dashboard/src/components/phone/PhoneInsightSheet.js');
const G = await import('../../dashboard/src/components/phone/PhoneWidgetGallery.js');
const L = await import('../../dashboard/src/lib/phoneDeepLink.js');
const TF = await import('../../dashboard/src/lib/textFold.js');
const { RequestError } = await import('../../dashboard/src/api/client.js');
const { landingPath, DEEP_LINK_WHITELIST, renderMacLoginPage } = await import('../../src/server/handsfree-login.js');

type Item = import('../../dashboard/src/components/phone/PhoneWidgets.js').BoardItemView;
type H = import('../../dashboard/src/components/phone/PhoneInsightFace.js').InsightHeadlineView;
const t = (k: string) => k;
const NOW = Date.parse('2026-12-12T10:00:00Z');

const head = (over: Partial<H> = {}): H => ({
  render: 'line', title: 'Aktif Öğretmen (WAU)', unit: 'öğretmen', value: 126, prev: 142, granularity: 'weekly',
  points: [180, 184, 150, 140, 130, 128, 120, 160, 170, 142, 126], freshness: 'fresh', failing: false, ageMin: 12,
  manual: false, lastOkAt: '2026-11-28T09:00:00Z', ...over,
});
const lab = (key: string, size: Item['size'], h: H | null, over: Partial<Item> = {}): Item => ({
  source: 'dc', key, vault: 'Tilki', id: 'insight', title: h?.title ?? 'wau', size, sizes: ['small', 'medium', 'large'], state: 'on',
  doc: null, image: null, fetchedAt: h?.lastOkAt ?? null, error: null, installed: false, every: 15,
  lab: h ? { slug: 'wau', title: h.title, headline: h } : { slug: 'wau', title: 'wau', headline: null, gone: true }, ...over,
});
const board = (items: Item[]) => ({ items, homeScreen: { dc: 'ok' as const } });
const renderBoard = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(W.PhoneWidgets, {
  asleep: false, onWake: () => {}, onOpenAgenda: () => {}, onOpenChats: () => {}, now: NOW, ...props,
} as never));
const cell = (html: string, key: string) => html.split('class="pg-wd-card pg-wd-lab"').find((c) => c.includes(`data-testid="pg-wd-lab-${key}"`)) ?? '';

beforeEach(() => { store.clear(); S.data = undefined; R.resetInsightRefreshForTests(); });
afterEach(() => { vi.useRealTimers(); });

describe('the insight face (IW-AC6)', () => {
  it('small: number and change, no ↻ when fresh; medium: the trend and a quiet ↻; large: the chart fallback', () => {
    S.data = board([
      lab('aaaaaaaaaaaaaaa1', 'small', head()),
      lab('aaaaaaaaaaaaaaa2', 'medium', head()),
      lab('aaaaaaaaaaaaaaa3', 'large', head()),
    ]);
    const html = renderBoard();
    const s = cell(html, 'aaaaaaaaaaaaaaa1');
    expect(s).toContain('data-testid="pg-wd-lab-value">126<');
    expect(s).toContain('▼ 16</b> phone.widgets.insight.since.weekly');
    expect(s).not.toContain('pg-wd-rf');
    const m = cell(html, 'aaaaaaaaaaaaaaa2');
    expect(m).toContain('class="pg-wd-spark"');
    expect(m).toMatch(/class="pg-wd-rf" data-tone="quiet"/);
    expect(m).toContain('Tilki · phone.widgets.ago.min');
    const l = cell(html, 'aaaaaaaaaaaaaaa3');
    expect(l).toContain('pg-wd-spark--large');
    // The cell is not a button: the ↻ inside it is.
    expect(html).toMatch(/role="button" tabindex="0" class="pg-wd-cell pg-hold"/);
    expect(html).not.toMatch(/<button[^>]*class="pg-wd-cell/);
  });

  it('states: stale amber ↻ and line, failing keeps the value, manual quiet, never, gone and hidden without ↻', () => {
    S.data = board([
      lab('bbbbbbbbbbbbbbb1', 'medium', head({ freshness: 'stale', ageMin: 3 * 1440 })),
      lab('bbbbbbbbbbbbbbb2', 'medium', head({ failing: true, freshness: 'stale' })),
      lab('bbbbbbbbbbbbbbb3', 'small', head({ manual: true, freshness: 'stale', ageMin: 3 * 1440 })),
      lab('bbbbbbbbbbbbbbb4', 'medium', head({ freshness: 'never', value: null, prev: null, points: [], lastOkAt: null, ageMin: null })),
      lab('bbbbbbbbbbbbbbb5', 'medium', null),
      { ...lab('bbbbbbbbbbbbbbb6', 'medium', null), vault: '', title: '', lab: { hidden: true } },
    ]);
    const html = renderBoard();
    const stale = cell(html, 'bbbbbbbbbbbbbbb1');
    expect(stale).toMatch(/class="pg-wd-rf" data-tone="warn"/);
    expect(stale).toMatch(/data-tone="warn"[^>]*>phone\.widgets\.insight\.stale</);
    const failing = cell(html, 'bbbbbbbbbbbbbbb2');
    expect(failing).toContain('>126<');
    expect(failing).toContain('phone.widgets.insight.failing.date');
    const manual = cell(html, 'bbbbbbbbbbbbbbb3');
    // A manual small face is not fresh, so its ↻ shows, quiet.
    expect(manual).toMatch(/class="pg-wd-rf" data-tone="quiet"/);
    expect(manual).toContain('phone.widgets.insight.manual');
    const never = cell(html, 'bbbbbbbbbbbbbbb4');
    expect(never).toContain('phone.widgets.insight.never');
    expect(never).toMatch(/class="pg-wd-rf" data-tone="warn"/);
    const gone = cell(html, 'bbbbbbbbbbbbbbb5');
    expect(gone).toContain('phone.widgets.insight.gone');
    expect(gone).not.toContain('pg-wd-rf');
    const hidden = cell(html, 'bbbbbbbbbbbbbbb6');
    expect(hidden).toContain('phone.widgets.insight.hidden');
    expect(hidden).not.toContain('pg-wd-rf');
    expect(hidden).not.toContain('Tilki');
  });

  it('Mac asleep: dimmed, the asleep foot, the ↻ still there', () => {
    S.data = board([lab('ccccccccccccccc1', 'medium', head())]);
    const html = renderBoard({ asleep: true });
    expect(html).toMatch(/data-dim="true"/);
    // No read stamp (a board never read from the Mac): "can't reach, not refreshed".
    expect(html).toMatch(/class="pg-wd-foot" data-tone="warn"[^>]*>phone\.widgets\.insight\.unreachable/);
    expect(html).not.toContain('phone.widgets.asleep');
    expect(html).toContain('pg-wd-rf');
  });

  it('pure rules: tone, ↻ placement, foot per state and per ↻ result, change words, ages', () => {
    expect(F.insightTone(head())).toBe('quiet');
    expect(F.insightTone(head({ freshness: 'stale' }))).toBe('warn');
    expect(F.insightTone(head({ freshness: 'never' }))).toBe('warn');
    expect(F.insightTone(head({ manual: true, freshness: 'stale' }))).toBe('quiet');
    expect(F.insightTone(head({ manual: true, failing: true }))).toBe('warn');
    const it = (size: 'small' | 'medium' | 'large', h: H) => ({ key: 'k', vault: 'Tilki', size, lab: { slug: 'wau', title: h.title, headline: h } });
    expect(F.showsRefresh(it('small', head()))).toBe(false);
    expect(F.showsRefresh(it('small', head({ freshness: 'stale' })))).toBe(true);
    expect(F.showsRefresh(it('small', head({ failing: true })))).toBe(true);
    expect(F.showsRefresh(it('medium', head()))).toBe(true);
    expect(F.showsRefresh({ size: 'medium', lab: { hidden: true } })).toBe(false);
    expect(F.labFoot(it('medium', head()), 'running', t, 'tr')).toEqual({ text: 'phone.widgets.insight.refreshing', tone: 'busy' });
    expect(F.labFoot(it('medium', head()), 'ok', t, 'tr').tone).toBe('ok');
    expect(F.labFoot(it('medium', head()), 'unchanged', t, 'tr').text).toBe('phone.widgets.insight.unchanged');
    expect(F.labFoot(it('medium', head()), 'failed', t, 'tr')).toEqual({ text: 'phone.widgets.insight.failedAgain.date', tone: 'warn' });
    expect(F.labFoot(it('medium', head()), 'unreachable', t, 'tr').text).toBe('phone.widgets.insight.unreachable');
    expect(F.labFoot(it('small', head({ failing: true })), 'idle', t, 'tr').text).toBe('phone.widgets.insight.failing');
    expect(F.changeOf(head({ value: 7.6, prev: 6.7, granularity: 'daily' }), t)).toMatchObject({ dir: 'up', words: 'phone.widgets.insight.since.daily' });
    expect(F.changeOf(head({ prev: null }), t)).toBeNull();
    expect(F.ageWords(3 * 1440, t)).toBe('phone.widgets.insight.ago.day');
    expect(F.ageWords(90, t)).toBe('phone.widgets.ago.hour');
    expect(F.shortDate('2026-11-28T09:00:00Z', 'tr')).toBe('28 Kas');
  });
});

describe('the ↻ (IW-AC11)', () => {
  it('reads the status, never only the HTTP success', () => {
    expect(R.syncResultKind({ results: [{ slug: 'wau', status: 'ok' }], failed: [] }, 'wau')).toBe('ok');
    expect(R.syncResultKind({ results: [{ slug: 'wau', status: 'fresh' }], failed: [] }, 'wau')).toBe('unchanged');
    expect(R.syncResultKind({ results: [{ slug: 'wau', status: 'skipped' }], failed: [] }, 'wau')).toBe('unchanged');
    expect(R.syncResultKind({ results: [{ slug: 'wau', status: 'failed' }], failed: [{ slug: 'wau' }] }, 'wau')).toBe('failed');
    expect(R.syncResultKind({ results: [], failed: [] }, 'wau')).toBe('failed');
  });

  it('one press sends {slug, force:"user"} once; 404 = gone, a network error or the 190 s wait = unreachable', async () => {
    const post = vi.fn(async () => ({ results: [{ slug: 'wau', status: 'ok' }], failed: [] }));
    expect(await R.runInsightRefresh('Tilki', 'wau', post)).toBe('ok');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ slug: 'wau', force: 'user' });
    expect(await R.runInsightRefresh('Tilki', 'wau', async () => { throw new RequestError('x', 404, 'not_found'); })).toBe('gone');
    expect(await R.runInsightRefresh('Tilki', 'wau', async () => { throw new TypeError('Failed to fetch'); })).toBe('unreachable');
    // An answer of the Mac's is never "can't reach the Mac"; a gateway that could not reach it is.
    for (const st of [400, 401, 500]) expect(await R.runInsightRefresh('Tilki', 'wau', async () => { throw new RequestError('x', st, 'e'); }), String(st)).toBe('failed');
    for (const st of [0, 502, 504, 524, 530]) expect(await R.runInsightRefresh('Tilki', 'wau', async () => { throw new RequestError('x', st, 'e'); }), String(st)).toBe('unreachable');
    vi.useFakeTimers();
    const slow = R.runInsightRefresh('Tilki', 'wau', () => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(R.REFRESH_WAIT_MS);
    expect(await slow).toBe('unreachable');
  });

  it('a source running 45 s still ends in its own result (the wait is 190 s)', async () => {
    vi.useFakeTimers();
    const p = R.runInsightRefresh('Tilki', 'wau', () => new Promise((res) => setTimeout(() => res({ results: [{ slug: 'wau', status: 'failed' }], failed: [{ slug: 'wau' }] }), 45_000)));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await p).toBe('failed');
  });

  it('one in flight per insight; the result line returns to idle after 4 s; asleep sends nothing', async () => {
    vi.useFakeTimers();
    let release: (v: 'ok') => void = () => {};
    const run = vi.fn(() => new Promise<'ok'>((r) => { release = r; }));
    const settled = vi.fn();
    expect(R.startInsightRefresh('Tilki', 'wau', { run, onSettled: settled })).toBe(true);
    expect(R.refreshStateOf('Tilki', 'wau')).toBe('running');
    expect(R.startInsightRefresh('Tilki', 'wau', { run })).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    // Another project's insight of the same slug is its own.
    expect(R.refreshStateOf('Second-brain', 'wau')).toBe('idle');
    release('ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(R.refreshStateOf('Tilki', 'wau')).toBe('ok');
    expect(settled).toHaveBeenCalledWith('ok');
    await vi.advanceTimersByTimeAsync(R.REFRESH_RESULT_MS);
    expect(R.refreshStateOf('Tilki', 'wau')).toBe('idle');
    const run2 = vi.fn();
    R.startInsightRefresh('Tilki', 'wau', { asleep: true, run: run2 as never });
    expect(run2).not.toHaveBeenCalled();
    expect(R.refreshStateOf('Tilki', 'wau')).toBe('unreachable');
  });

  it('a running face: spinner, disabled, number dimmed, "Yenileniyor…"; no error text anywhere', async () => {
    R.startInsightRefresh('Tilki', 'wau', { run: () => new Promise(() => undefined) });
    S.data = board([lab('ddddddddddddddd1', 'medium', head({ failing: true }))]);
    const html = renderBoard();
    expect(html).toMatch(/class="pg-wd-rf"[^>]*data-state="running"[^>]*disabled/);
    expect(html).toContain('pg-wd-rf-spin');
    expect(html).toMatch(/class="pg-wd-lab-fig" data-busy="true"/);
    expect(html).toContain('phone.widgets.insight.refreshing');
    expect(html).not.toMatch(/error|401|Unauthorized/i);
  });
});

describe('the tap sheet (IW-AC9)', () => {
  it('the meaning: the first paragraph under ## Meaning, marks dropped', () => {
    expect(SH.meaningParagraph('Intro.\n\n## Meaning\n\nSon **7 günde** en az bir ders yapan\nöğretmen sayısı.\n\nİkinci paragraf.\n## Next')).toBe('Son 7 günde en az bir ders yapan öğretmen sayısı.');
    expect(SH.meaningParagraph('# Title\n\nPlain first paragraph.')).toBe('Plain first paragraph.');
    expect(SH.meaningParagraph(null)).toBe('');
  });
  it('the freshness line names every state; the green dot only on fresh, working data', () => {
    const t = (k: string) => (k === 'phone.widgets.insight.asleep' ? 'son {at}' : k);
    const muted = { text: 'Tilki', tone: 'muted' as const };
    const never = SH.sheetFresh(head({ freshness: 'never', value: null, prev: null }), 'idle', muted, t);
    expect(never).toEqual({ text: 'phone.widgets.insight.never', tone: 'muted', dot: false, never: true });
    // A value missing while the cache says fresh is the same no-data state, as on the face.
    expect(SH.sheetFresh(head({ value: null }), 'idle', muted, t).never).toBe(true);
    expect(SH.sheetFresh(head({ manual: true, freshness: 'stale' }), 'idle', { text: 'manual', tone: 'muted' }, t)).toMatchObject({ text: 'manual', dot: false });
    expect(SH.sheetFresh(head({ failing: true }), 'idle', { text: 'failing', tone: 'warn' }, t)).toMatchObject({ tone: 'warn', dot: false });
    expect(SH.sheetFresh(head({ freshness: 'stale' }), 'idle', { text: 'stale', tone: 'warn' }, t)).toMatchObject({ tone: 'warn', dot: false });
    expect(SH.sheetFresh(head(), 'running', { text: 'busy', tone: 'busy' }, t)).toMatchObject({ tone: 'busy', dot: false });
    expect(SH.sheetFresh(head(), 'idle', muted, t)).toEqual({ text: 'phone.widgets.insight.updatedAgo', tone: 'muted', dot: true, never: false });
  });
});

describe('the face against mockup-3 (IW-AC6)', () => {
  it('small drops a word unit and keeps a currency; large names the peak', () => {
    S.data = board([
      lab('fffffffffffffff1', 'small', head()),
      lab('fffffffffffffff2', 'small', head({ unit: '₺' })),
      lab('fffffffffffffff3', 'medium', head()),
      lab('fffffffffffffff4', 'large', head()),
    ]);
    const html = renderBoard();
    expect(cell(html, 'fffffffffffffff1')).not.toContain('pg-wd-lab-unit');
    expect(cell(html, 'fffffffffffffff2')).toContain('<span class="pg-wd-lab-unit">₺</span>');
    expect(cell(html, 'fffffffffffffff3')).toContain('<span class="pg-wd-lab-unit">öğretmen</span>');
    expect(cell(html, 'fffffffffffffff3')).not.toContain('phone.widgets.insight.peak');
    expect(cell(html, 'fffffffffffffff4')).toContain(' · phone.widgets.insight.peak');
  });
});

describe('the picker (IW-AC7)', () => {
  const ins = (slug: string, title: string, category: string | null) => ({ slug, title, category, render: 'line', latest: 1, fetchedAt: null } as never);
  const list = [
    ins('wau', 'Haftalık Aktif Öğretmen', 'Growth'), ins('wau2', 'Haftalık Aktif Öğretmen (yeni)', 'Growth'),
    ins('subs', 'Aktif Aboneler (Paddle)', 'Revenue'), ins('org', 'Aktif Kurum', null), ins('mrr', 'MRR (Paddle)', 'Revenue'), ins('cac', 'CAC', 'Ads'),
  ];
  it('"aktif" leaves the four active ones, whatever the case and the dotless ı', () => {
    expect(P.pickerSections(list, 'aktif', new Set()).count).toBe(4);
    expect(P.pickerSections(list, 'AKTİF', new Set()).count).toBe(4);
    expect(P.pickerSections(list, 'ogretmen', new Set()).count).toBe(2);
  });
  it('the search hit is marked in the title in its own letters, Turkish fold included', () => {
    expect(TF.foldRange('Haftalık Aktif Öğretmen', 'aktif')).toEqual([9, 14]);
    expect(TF.foldRange('Haftalık Aktif Öğretmen', 'ogret')).toEqual([15, 20]);
    expect(TF.foldRange('Haftalık', 'lik')).toEqual([5, 8]);
    expect(TF.foldRange('📈 Aktif', 'aktif')).toEqual([3, 8]);
    expect(TF.foldRange('CAC', 'zz')).toBeNull();
    expect(TF.foldRange('CAC', '  ')).toBeNull();
  });
  it('grouped by category in the Lab order, uncategorised last, added ones under Added', () => {
    const s = P.pickerSections(list, '', new Set(['mrr']));
    expect(s.groups.map((g) => g.category)).toEqual(['Growth', 'Revenue', 'Ads', null]);
    expect(s.added.map((i) => i.slug)).toEqual(['mrr']);
    expect(s.groups.flatMap((g) => g.rows).some((i) => i.slug === 'mrr')).toBe(false);
  });
  it('the results header counts only rows still to add; "no match" only when nothing matched', () => {
    const s = P.pickerSections(list, 'aktif', new Set(['subs']));
    expect(s.count).toBe(3);
    expect(s.hits).toBe(4);
    const all = P.pickerSections(list, 'cac', new Set(['cac']));
    expect(all.count).toBe(0);
    expect(all.hits).toBe(1);
  });
  it('the asleep foot reads the board read time, never the insight data time', () => {
    const t = (k: string) => (k === 'phone.widgets.insight.asleep' ? 'son {at}' : k);
    const now = new Date(2026, 11, 12, 23, 50).getTime();
    const html = (() => { S.data = { ...board([lab('ccccccccccccccc2', 'medium', head({ lastOkAt: '2026-11-28T09:00:00Z', failing: true }))]), readAt: new Date(2026, 11, 12, 23, 40).toISOString() }; return renderBoard({ asleep: true, now }); })();
    expect(html).toContain('phone.widgets.insight.asleep');
    expect(W.asleepFoot(new Date(2026, 11, 12, 23, 40).toISOString(), now, 'en', t)).toBe('son 23:40');
    expect(W.asleepFoot(null, now, 'tr', t)).toBe('phone.widgets.insight.unreachable');
    expect(F.lastSeenAt(new Date(2026, 11, 12, 23, 40).toISOString(), now, 'en')).toBe('23:40');
    const stamped = W.stampRead({ items: [], homeScreen: { dc: 'ok' } }, Date.parse('2026-12-12T10:00:00Z'));
    expect(stamped.readAt).toBe('2026-12-12T10:00:00.000Z');
  });
  it('only an answer of the Mac moves the read stamp; a reorder on the phone keeps it', () => {
    const cache = new Map<string, unknown>();
    const qc = { setQueryData: (k: unknown, v: unknown) => { cache.set(JSON.stringify(k), v); return v; }, getQueryData: (k: unknown) => cache.get(JSON.stringify(k)) } as never;
    const T = Date.parse('2026-12-12T09:00:00Z');
    const answered = W.boardFromMac(qc, board([]), T);
    expect(answered.readAt).toBe('2026-12-12T09:00:00.000Z');
    // An optimistic reorder (the Mac may be down): same stamp, even if the board handed in carries another.
    const local = W.boardLocal(qc, { ...board([]), readAt: '2026-12-12T11:00:00.000Z' });
    expect(local.readAt).toBe('2026-12-12T09:00:00.000Z');
    expect((cache.get(JSON.stringify(W.BOARD_KEY)) as { readAt?: string }).readAt).toBe('2026-12-12T09:00:00.000Z');
    // No answer yet: a local change carries no stamp at all.
    cache.clear();
    expect(W.boardLocal(qc, board([])).readAt).toBeUndefined();
  });
  it('an insight face asleep names the last time the phone heard the Mac', () => {
    const now = new Date(2026, 11, 12, 23, 50).getTime();
    expect(F.lastSeenAt(new Date(2026, 11, 12, 23, 40).toISOString(), now, 'tr')).toBe('23:40');
    expect(F.lastSeenAt(new Date(2026, 10, 28, 9, 5).toISOString(), now, 'tr')).toMatch(/28/);
    expect(F.lastSeenAt(null, now, 'tr')).toBe('');
  });
  it('the project step names each project with its count', () => {
    const html = renderToStaticMarkup(createElement(P.PhoneInsightPicker, {
      projects: [{ vault: 'Tilki', count: 37 }, { vault: 'Second-brain', count: 11 }], project: null,
      onProject: () => {}, added: new Set<string>(), busy: null, onAdd: () => {},
    }));
    expect(html).toContain('data-testid="pg-wi-project-Tilki"');
    expect(html).toContain('data-testid="pg-wi-project-Second-brain"');
  });
  it('the added set: every visible insight on the board by project and slug, never a hidden one', () => {
    const b = board([lab('eeeeeeeeeeeeeee1', 'medium', head()), { ...lab('eeeeeeeeeeeeeee2', 'medium', null), lab: { hidden: true } }]);
    expect([...G.addedInsights(b as never)]).toEqual(['Tilki\nwau']);
  });
});

describe('the deep link (IW-AC12)', () => {
  it('only the full pattern is a link', () => {
    expect(L.parseDeepLink('#widgets/insight/0123456789abcdef')).toEqual({ kind: 'insight', key: '0123456789abcdef', refresh: false });
    expect(L.parseDeepLink('#widgets/insight/0123456789abcdef/yenile')).toEqual({ kind: 'insight', key: '0123456789abcdef', refresh: true });
    for (const h of ['#widgets/insight/0123456789abcde', '#widgets/insight/0123456789abcdef0', '#widgets/insight/0123456789ABCDEF',
      '#widgets/insight/0123456789abcdef/yenile/x', '#x', '', '#widgets/insight/0123456789abcdef?x']) {
      expect(L.parseDeepLink(h), h).toBeNull();
    }
  });
  it('a /yenile link refreshes one insight at most once a minute', () => {
    const st = new Map<string, string>();
    const s = { getItem: (k: string) => st.get(k) ?? null, setItem: (k: string, v: string) => { st.set(k, v); } };
    expect(L.takeRefreshLink('a', NOW, s)).toBe(true);
    expect(L.takeRefreshLink('a', NOW + 30_000, s)).toBe(false);
    expect(L.takeRefreshLink('b', NOW + 30_000, s)).toBe(true);
    expect(L.takeRefreshLink('a', NOW + L.REFRESH_LINK_COOLDOWN_MS, s)).toBe(true);
  });
  it('the saved board never decides alone: a miss waits, a hit opens without refreshing until the Mac answers', () => {
    const link = { kind: 'insight' as const, key: 'aaaaaaaaaaaaaaaa', refresh: true };
    const on = new Set(['aaaaaaaaaaaaaaaa']);
    const off = new Set(['bbbbbbbbbbbbbbbb']);
    // The saved copy is older than the widget: wait for the live board.
    expect(L.deepLinkStep(link, off, 'saved')).toEqual({ open: null, refresh: false, done: false });
    expect(L.deepLinkStep(link, null, 'saved')).toEqual({ open: null, refresh: false, done: false });
    // The live board has it: open and refresh, done.
    expect(L.deepLinkStep(link, on, 'live')).toEqual({ open: 'aaaaaaaaaaaaaaaa', refresh: true, done: true });
    // On the saved copy: open, no refresh yet; the live board removed it: nothing opens, done.
    expect(L.deepLinkStep(link, on, 'saved')).toEqual({ open: 'aaaaaaaaaaaaaaaa', refresh: false, done: false });
    expect(L.deepLinkStep(link, off, 'live')).toEqual({ open: null, refresh: false, done: true });
    // The Mac did not answer: the saved hit stays open, no refresh is fired at it.
    expect(L.deepLinkStep(link, on, 'failed')).toEqual({ open: 'aaaaaaaaaaaaaaaa', refresh: false, done: true });
    expect(L.deepLinkStep({ ...link, refresh: false }, on, 'live').refresh).toBe(false);
  });
  it('a key on this board opens its sheet; with /yenile it starts one refresh; a key not on it opens nothing', () => {
    const done = vi.fn();
    S.data = board([lab('0123456789abcdef', 'medium', head())]);
    // Server rendering runs no effects: the link is read by the effect; here the pure parts.
    expect(W.insightOf(lab('0123456789abcdef', 'medium', head()))).toEqual({ slug: 'wau', title: head().title });
    expect(W.insightOf(lab('0123456789abcdef', 'medium', null))).toBeNull();
    expect(W.insightOf({ lab: { hidden: true } })).toBeNull();
    renderBoard({ deepLink: { kind: 'insight', key: 'ffffffffffffffff', refresh: true }, onDeepLinkDone: done });
    expect(R.refreshStateOf('Tilki', 'wau')).toBe('idle');
  });
});

describe('sign-in keeps a whitelisted deep link (IW-AC12, I7)', () => {
  it('restores only a whitelisted hash, never a full URL, a 17-hex key or anything else', () => {
    expect(landingPath('#widgets/insight/0123456789abcdef')).toBe('/#widgets/insight/0123456789abcdef');
    expect(landingPath('#widgets/insight/0123456789abcdef/yenile')).toBe('/#widgets/insight/0123456789abcdef/yenile');
    for (const h of ['#x', '', '#widgets/insight/0123456789abcdef0', '#https://evil.example/', '#//evil.example', '#widgets/insight/0123456789abcdef/yenile#x']) {
      expect(landingPath(h), h).toBe('/');
    }
  });
  it('the page script carries the same whitelist and lands only through it', () => {
    const { html } = renderMacLoginPage('tr', { revoked: false, qrFailed: false, fixedHost: true });
    expect(html).toContain(`var DEEP=[${DEEP_LINK_WHITELIST.map((r) => r.toString()).join(',')}]`);
    expect(html).not.toContain("location.replace('/')");
    expect(html).toContain('location.replace(home())');
    // The script's own rule, run as the page runs it.
    const deepSrc = html.slice(html.indexOf('var DEEP='), html.indexOf('var kept='));
    const deep = new Function(`${deepSrc}; return deep;`)() as (h: string) => string;
    expect(deep('#widgets/insight/0123456789abcdef/yenile')).toBe('#widgets/insight/0123456789abcdef/yenile');
    expect(deep('#x')).toBe('');
    expect(deep('#widgets/insight/0123456789abcdef0')).toBe('');
  });
});
