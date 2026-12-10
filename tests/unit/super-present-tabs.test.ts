/**
 * The Super page's presentation tabs (owner 25 Nov: "her sunumu önce sonrasını ayrı tab olarak
 * açman çok kötü... 5 kere çarpıya basacak"; maketler "Onayla, yap"): a presentation is one tab,
 * its pictures are walked inside it, one × closes it, Close others / Close all are one gesture, a
 * job opens as its own tab and never replaces the presentation, a waiting one never takes focus.
 */
import { describe, expect, it } from 'vitest';
import {
  activeTab, closeTabs, keptAfter, opensSideBySide, pageTabs, pairOf, presentKey, presentName, reopenable, slideLabel, slideLabels, stepIndex,
} from '../../dashboard/src/components/sleepy/super/presentTabs.js';
import { PAGE, planPage } from '../../dashboard/src/components/sleepy/super/superPage.js';
import type { StageItem } from '../../dashboard/src/components/sleepy/super/superLayout.js';
import type { PresentQueue } from '../../dashboard/src/lib/superTypes.js';

const known = new Set(['a', 'b', 'c', 'd', 'e', 'job']);
const q = (...items: Array<[string, string[]]>): PresentQueue => ({ items: items.map(([id, cards]) => ({ id, cards, at: 1 })), seen: 0, seq: 9, showing: items[0]?.[0] });

describe('one presentation = one tab (event 1)', () => {
  it('the owner\'s case (26 Nov): Önce and Sonra presented as one group are ONE tab, side by side, named for both', () => {
    const tabs = pageTabs({ view: { mode: 'present', cards: ['a', 'b'], layout: 'compare' }, kept: [], jobs: [], known });
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: 'present', cards: ['a', 'b'], live: true });
    expect(opensSideBySide(['Önce', 'Sonra'])).toBe(true);
    expect(opensSideBySide(['Önce', 'Sonra'], 'compare')).toBe(true);
    expect(presentName(['Önce', 'Sonra'])).toBe('Önce / Sonra');
    expect(presentName(['Önce', 'Sonra'], 'Ana sayfa')).toBe('Ana sayfa');
    expect(presentName(['Ödeme: önce', 'Ödeme: sonra'])).toBe('Ödeme');
    // Without the compare layout the pair still opens side by side, one tab.
    expect(pageTabs({ view: { mode: 'present', cards: ['a', 'b'] }, kept: [], jobs: [], known })).toHaveLength(1);
  });
  it('three pictures presented are ONE tab, not three', () => {
    const tabs = pageTabs({ view: { mode: 'present', cards: ['a', 'b', 'c'] }, kept: [], jobs: [], known });
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: 'present', cards: ['a', 'b', 'c'], live: true });
  });
  it('a presentation waiting in the queue is a second tab, with its item (the dot, never the focus)', () => {
    const tabs = pageTabs({ view: { mode: 'present', cards: ['a', 'b', 'c'] }, queue: q(['pq1', ['a', 'b', 'c']], ['pq2', ['d', 'e']]), kept: [], jobs: [], known });
    expect(tabs.map((t) => t.cards)).toEqual([['a', 'b', 'c'], ['d', 'e']]);
    expect(tabs[0].queued).toBeUndefined();
    expect(tabs[1]).toMatchObject({ queued: 'pq2' });
    expect(activeTab(tabs, null)?.key).toBe(tabs[0].key);
  });
  it('a job opened from Today is its own tab beside the presentation (events 6, 7)', () => {
    const tabs = pageTabs({ view: { mode: 'present', cards: ['a', 'b'] }, kept: [], jobs: ['job'], known });
    expect(tabs.map((t) => t.kind)).toEqual(['present', 'job']);
    expect(activeTab(tabs, 'j:job')?.kind).toBe('job');
    // The presentation is still there: going back is one click.
    expect(activeTab(tabs, presentKey(['a', 'b']))?.live).toBe(true);
  });
  it('a presentation he saw keeps its tab after the view moved on', () => {
    const kept = keptAfter([], { mode: 'present', cards: ['a', 'b'] }, known);
    const tabs = pageTabs({ view: { mode: 'present', cards: ['d'] }, kept, jobs: [], known });
    expect(tabs.map((t) => [t.cards, !!t.live])).toEqual([[['a', 'b'], false], [['d'], true]]);
  });
  it('a presentation that grew in place replaces its smaller self, a closed card leaves it', () => {
    expect(keptAfter([['a', 'b'], ['d']], { mode: 'present', cards: ['a', 'b', 'c'] }, known)).toEqual([['a', 'b', 'c'], ['d']]);
    expect(keptAfter([['a', 'x']], { mode: 'float' }, known)).toEqual([['a']]);
    expect(keptAfter([['x']], { mode: 'float' }, known)).toEqual([]);
  });
  it('a page the Super put side by side is a tab', () => {
    const tabs = pageTabs({ view: { mode: 'half', card: 'e' }, kept: [], jobs: [], known });
    expect(tabs).toEqual([{ key: 'h:e', kind: 'half', cards: ['e'], live: true }]);
  });
  it('a closed tab falls to its right neighbour, then its left (Chrome)', () => {
    const before = pageTabs({ view: { mode: 'float' }, kept: [['a'], ['b'], ['c']], jobs: [], known });
    const after = before.filter((t) => t.key !== presentKey(['b']));
    expect(activeTab(after, presentKey(['b']), before)?.key).toBe(presentKey(['c']));
    const last = before.filter((t) => t.key !== presentKey(['c']));
    expect(activeTab(last, presentKey(['c']), before)?.key).toBe(presentKey(['b']));
    expect(activeTab(before, 'today')).toBeNull();
  });
});

describe('closing (events 8, 9, 11)', () => {
  const ctx = (queue?: PresentQueue) => ({ kept: [['a', 'b', 'c']], jobs: ['job'], ...(queue ? { queue } : {}) });
  const tabs = (queue?: PresentQueue) => pageTabs({ view: { mode: 'present', cards: ['a', 'b', 'c'] }, queue, kept: [['a', 'b', 'c']], jobs: ['job'], known });
  it('the × of a 3-picture presentation is ONE close: the exit, its cards kept, reopenable', () => {
    const t = tabs();
    const r = closeTabs(t, t[0].key, 'one', ctx());
    expect(r.exit).toBe(true);
    expect(r.kept).toEqual([]);
    expect(r.jobs).toEqual(['job']);
    expect(r.closed).toEqual([['a', 'b', 'c']]);
  });
  it('the owner\'s flow (26 Nov): two presentations arrive, × on the one shown selects the next one, never Today', () => {
    const queue = q(['pq1', ['a', 'b', 'c']], ['pq2', ['d', 'e']]);
    const t = tabs(queue);
    const r = closeTabs(t, t[0].key, 'one', { ...ctx(queue), active: t[0].key });
    // Right neighbour is the job tab, but a presentation wins: the waiting one, shown in the same body.
    expect(r.next).toBe(presentKey(['d', 'e']));
    expect(r).toMatchObject({ exit: true, queue: { op: 'show', item: 'pq2' } });
  });
  it('× on the last presentation: a kept one on its left is shown again; with none left, Today (or the job)', () => {
    const t = pageTabs({ view: { mode: 'present', cards: ['d'] }, kept: [['a', 'b'], ['d']], jobs: [], known });
    const r = closeTabs(t, presentKey(['d']), 'one', { kept: [['a', 'b'], ['d']], jobs: [], active: presentKey(['d']) });
    expect(r.next).toBe(presentKey(['a', 'b']));
    expect(r).toMatchObject({ exit: true, present: ['a', 'b'] });
    const only = pageTabs({ view: { mode: 'present', cards: ['d'] }, kept: [['d']], jobs: [], known });
    expect(closeTabs(only, presentKey(['d']), 'one', { kept: [['d']], jobs: [], active: presentKey(['d']) }).next).toBe('today');
    const withJob = pageTabs({ view: { mode: 'present', cards: ['d'] }, kept: [['d']], jobs: ['job'], known });
    expect(closeTabs(withJob, presentKey(['d']), 'one', { kept: [['d']], jobs: ['job'], active: presentKey(['d']) }).next).toBe('j:job');
    // A presentation in its own window is never the one picked next.
    const hid = closeTabs(t, presentKey(['d']), 'one', { kept: [['a', 'b'], ['d']], jobs: [], active: presentKey(['d']), hidden: new Set([presentKey(['a', 'b'])]) });
    expect(hid.next).toBe('today');
    expect(hid.present).toBeUndefined();
  });
  it('× on a tab in the background changes nothing on screen', () => {
    const queue = q(['pq1', ['a', 'b', 'c']], ['pq2', ['d', 'e']]);
    const t = tabs(queue);
    const r = closeTabs(t, t[1].key, 'one', { ...ctx(queue), active: t[0].key });
    expect(r.next).toBeUndefined();
    expect(r).toMatchObject({ queue: { op: 'drop', item: 'pq2' } });
  });
  it('a waiting tab\'s × drops its item and leaves the screen', () => {
    const queue = q(['pq1', ['a', 'b', 'c']], ['pq2', ['d', 'e']]);
    const t = tabs(queue);
    const r = closeTabs(t, t[1].key, 'one', ctx(queue));
    expect(r).toMatchObject({ queue: { op: 'drop', item: 'pq2' } });
    expect(r.exit).toBeUndefined();
  });
  it('Close all (2 presentations + 1 job) is one gesture: exit + clear in one body, nothing kept', () => {
    const queue = q(['pq1', ['a', 'b', 'c']], ['pq2', ['d', 'e']]);
    const r = closeTabs(tabs(queue), null, 'all', ctx(queue));
    expect(r).toMatchObject({ exit: true, queue: { op: 'clear', item: 'pq1' }, kept: [], jobs: [] });
    expect(r.closed).toHaveLength(2);
  });
  it('Close others on a job keeps the job and leaves the presentation', () => {
    const t = tabs();
    const r = closeTabs(t, 'j:job', 'others', ctx());
    expect(r).toMatchObject({ exit: true, jobs: ['job'], kept: [] });
  });
  it('Close others on a kept presentation the view does not show makes it his presentation', () => {
    const t = pageTabs({ view: { mode: 'present', cards: ['d'] }, kept: [['a', 'b'], ['d']], jobs: [], known });
    const r = closeTabs(t, presentKey(['a', 'b']), 'others', { kept: [['a', 'b'], ['d']], jobs: [] });
    expect(r.present).toEqual(['a', 'b']);
    expect(r.exit).toBeUndefined();
    expect(r.kept).toEqual([['a', 'b']]);
  });
  it('Reopen closed tab brings back the newest one whose cards are still there', () => {
    expect(reopenable([['a'], ['x'], ['b', 'x']], known)).toEqual({ cards: ['b'], rest: [['a'], ['x']] });
    expect(reopenable([['x']], known)).toBeNull();
  });
});

describe('names, labels, walking (events 2, 3, 4)', () => {
  it('the tab is named by what its titles share; a picture by what is left', () => {
    expect(presentName(['Ödeme: önce', 'Ödeme: sonra', 'Ödeme: telefon'])).toBe('Ödeme');
    expect(presentName(['Ödeme ekranı · önce', 'Ödeme ekranı · sonra'])).toBe('Ödeme ekranı');
    expect(presentName(['Kupon', 'Fatura'])).toBe('Kupon');
    expect(presentName(['a', 'b'], 'Grup')).toBe('Grup');
    expect(slideLabel('Ödeme: önce', 'Ödeme')).toBe('Önce');
    expect(slideLabel('ilk', 'Ödeme')).toBe('İlk');
  });
  it('a picture is labelled by what tells it apart, even when the tab shows its group name (owner 2026-12-10)', () => {
    const titles = ['Paketlerim · bugün', 'Paketlerim · öneri: liste', 'Paketlerim · öneri: paket detayı'];
    expect(slideLabels(titles, 'Images 2')).toEqual(['Bugün', 'Öneri: liste', 'Öneri: paket detayı']);
    expect(slideLabels(titles)).toEqual(['Bugün', 'Öneri: liste', 'Öneri: paket detayı']);
    expect(slideLabels(['Ödeme önce', 'Ödeme sonra'], 'Ödeme')).toEqual(['Önce', 'Sonra']);
    expect(slideLabels(['Kupon', 'Fatura'], 'Grup')).toEqual(['Kupon', 'Fatura']);
    expect(slideLabels(['Tek resim'])).toEqual(['Tek resim']);
    expect(slideLabels(titles, 'Paket')).toEqual(['Bugün', 'Öneri: liste', 'Öneri: paket detayı']);
    expect(slideLabels(['Paket', 'Paketlerim · bugün'])).toEqual(['Paket', 'Paketlerim · bugün']);
    expect(slideLabels(['iPhone ekranı', 'iPhone detay'], 'Grup')).toEqual(['iPhone ekranı', 'iPhone detay']);
  });
  it('a before / after pair, or a compare layout, opens side by side', () => {
    expect(opensSideBySide(['Önce', 'Sonra', 'Telefon'])).toBe(true);
    expect(opensSideBySide(['Before', 'After'])).toBe(true);
    expect(opensSideBySide(['Kupon', 'Fatura'])).toBe(false);
    expect(opensSideBySide(['Kupon', 'Fatura'], 'compare')).toBe(true);
    expect(opensSideBySide(['Önce'])).toBe(false);
  });
  it('← → wrap, and side by side pairs the picked picture with the next', () => {
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(pairOf(['a', 'b', 'c'], 'a')).toEqual(['a', 'b']);
    expect(pairOf(['a', 'b', 'c'], 'c')).toEqual(['b', 'c']);
    expect(pairOf(['a'], 'a')).toBeNull();
  });
});

describe('planPage with the tab model', () => {
  const card = (id: string): StageItem => ({ id, kind: 'image', place: 'float', shape: 'square' } as StageItem);
  const items = ['a', 'b', 'c', 'job'].map(card);
  const S = { width: 1208, height: 840 };
  it('a presentation tab: one picture under its bar, the strip at the bottom, the others behind the tab', () => {
    const p = planPage(items, { mode: 'present', cards: ['a', 'b', 'c'] }, S, { tabs: { cards: ['a', 'b', 'c', 'job'], show: ['b'], present: { count: 3 } } });
    expect(p.cards.b.where).toBe('present');
    expect(p.cards.a.where).toBe('tab');
    expect(p.cards.job.where).toBe('tab');
    expect(p.page.bar?.y).toBe(PAGE.TABS);
    expect(p.page.thumbs?.height).toBe(PAGE.THUMBS);
    expect(p.cards.b.rect.y).toBe(PAGE.TABS + PAGE.BAR);
    expect(p.cards.b.rect.y + p.cards.b.rect.height).toBeLessThanOrEqual(S.height - PAGE.THUMBS);
  });
  it('side by side: two pictures share the body, neither overlaps', () => {
    const p = planPage(items, { mode: 'present', cards: ['a', 'b', 'c'] }, S, { tabs: { cards: ['a', 'b', 'c'], show: ['a', 'b'], present: { count: 3 } } });
    const a = p.cards.a.rect;
    const b = p.cards.b.rect;
    expect(p.cards.a.where).toBe('present');
    expect(p.cards.b.where).toBe('present');
    expect(a.width).toBe(b.width);
    expect(a.x + a.width).toBeLessThan(b.x);
  });
  it('a job tab: its chat takes the whole body, no bar, no strip', () => {
    const p = planPage(items, { mode: 'present', cards: ['a', 'b', 'c'] }, S, { tabs: { cards: ['a', 'b', 'c', 'job'], show: ['job'] } });
    expect(p.cards.job.where).toBe('present');
    expect(p.cards.a.where).toBe('tab');
    expect(p.page.bar).toBeUndefined();
  });
  it('Today: nothing shown, the column is Today with the tab row', () => {
    const p = planPage(items, { mode: 'present', cards: ['a'] }, S, { tabs: { cards: ['a'], show: [] } });
    expect(p.page.open).toBeNull();
    expect(p.page.rect.width).toBe(PAGE.TODAY);
    expect(p.page.tabs).toBeDefined();
  });
  it('one picture: no bar on the desktop, the picture under the tab row with its padding (D15)', () => {
    const p = planPage(items, { mode: 'present', cards: ['a'] }, S, { tabs: { cards: ['a'], show: ['a'], present: { count: 1 } } });
    expect(p.page.bar).toBeUndefined();
    expect(p.page.thumbs).toBeUndefined();
    expect(p.cards.a.rect.y).toBe(PAGE.TABS + PAGE.PAD);
  });
  it('the phone: a presentation is a full page with no switch and no tab row', () => {
    const p = planPage(items, { mode: 'present', cards: ['a', 'b'] }, { width: 390, height: 800 }, { side: 'panel', tabs: { cards: ['a', 'b'], show: ['a'], present: { count: 2 } } });
    expect(p.page.full).toBe(true);
    expect(p.page.switch).toBe(false);
    expect(p.page.tabs).toBeUndefined();
    expect(p.page.bar?.y).toBe(0);
    expect(p.cards.a.rect.x).toBe(PAGE.PAD);
    expect(p.page.thumbs?.height).toBe(PAGE.THUMBS_PHONE);
  });
});

describe('a closed presentation never comes back as a waiting tab (owner 29 Nov recording)', () => {
  // The recording: the tab carried the waiting dot, its click opened it with the dot still there
  // and its × changed nothing. The window draws its close at once (the view floats), but the queue
  // is the server's to answer: until that answer, the item it had on screen, or the one he dropped,
  // read as a presentation waiting. usePageTabs holds every set the gesture closed (`closed`) off
  // the row until the save is answered: this is that moment, rule by rule.
  const known2 = new Set(['a1', 'a2', 'k', 'z']);
  const queue: PresentQueue = { items: [{ id: 'pq1', cards: ['a1', 'a2'], at: 1 }, { id: 'pq2', cards: ['k'], at: 2 }, { id: 'pq3', cards: ['z'], at: 3 }], seen: 0, seq: 3, showing: 'pq1' };
  const live = pageTabs({ view: { mode: 'present', cards: ['a1', 'a2'] }, queue, kept: [], jobs: [], known: known2 });
  const ctx = (active: string | null) => ({ kept: [['a1', 'a2']], jobs: [], queue, active });
  /** The row while the save is on its way: the view floated by the window, the queue untouched. */
  const inFlight = (intent: ReturnType<typeof closeTabs>, closing = true) => pageTabs({
    view: intent.present ? { mode: 'present', cards: intent.present } : { mode: 'float' }, queue, kept: intent.kept, jobs: [], known: known2,
    ...(closing ? { closing: new Set(intent.closed.map(presentKey).filter((k) => !intent.present || k !== presentKey(intent.present))) } : {}),
  });
  const row = (tabs: ReturnType<typeof pageTabs>) => tabs.map((t) => [t.cards.join('+'), t.queued ?? null]);

  it('× on the one on screen: it leaves at once, its neighbour waits with its dot until the answer', () => {
    const intent = closeTabs(live, presentKey(['a1', 'a2']), 'one', ctx(presentKey(['a1', 'a2'])));
    expect(intent.exit).toBe(true);
    expect(row(inFlight(intent))).toEqual([['k', 'pq2'], ['z', 'pq3']]);
    // Without the hold: the closed one came back with a dot (the recording).
    expect(row(inFlight(intent, false))).toContainEqual(['a1+a2', 'pq1']);
  });
  it('× on a waiting tab (drop): it leaves at once and does not wait for the server', () => {
    const intent = closeTabs(live, presentKey(['k']), 'one', ctx(presentKey(['a1', 'a2'])));
    expect(intent.queue).toEqual({ op: 'drop', item: 'pq2' });
    const tabs = pageTabs({ view: { mode: 'present', cards: ['a1', 'a2'] }, queue, kept: intent.kept, jobs: [], known: known2, closing: new Set(intent.closed.map(presentKey)) });
    expect(row(tabs)).toEqual([['a1+a2', null], ['z', 'pq3']]);
  });
  it('Close all (exit + clear): no waiting tab is left drawn while the answer is on its way', () => {
    const intent = closeTabs(live, null, 'all', ctx(presentKey(['a1', 'a2'])));
    expect(row(inFlight(intent))).toEqual([]);
  });
  it('Close others on a waiting tab: it is shown, the rest leave at once', () => {
    const intent = closeTabs(live, presentKey(['k']), 'others', ctx(presentKey(['a1', 'a2'])));
    expect(row(inFlight(intent))).toEqual([['k', null]]);
  });
  it('a close the server did not take: once answered, the tab is the live one again, no dot, and its × exits', () => {
    const d = live.find((t) => t.cards.includes('a1'))!;
    expect(d).toMatchObject({ live: true });
    expect(d.queued).toBeUndefined();
    expect(closeTabs(live, d.key, 'one', ctx(d.key)).exit).toBe(true);
  });
});
