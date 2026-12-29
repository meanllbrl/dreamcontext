/**
 * The one number of an insight with several parts (`lab/headline.ts`): the total where the parts
 * add up, else a part WITH its name, never a silent first part. Every surface asks this function.
 * Fictional data throughout.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindingIsMissing, canSumParts, headlineText, pickHeadline, unitWithPart } from '../../src/lib/lab/headline.js';
import { insightFallbackDoc, insightHeadline } from '../../src/lib/lab/widget-headline.js';
import { createInsight, readCache, writeCache } from '../../src/lib/lab/store.js';
import { bindInsight, syncInsight } from '../../src/lib/lab/sync.js';
import { createObjective, getObjective } from '../../src/lib/objectives-store.js';
import { resolveFrame } from '../../src/lib/lab/frames.js';
import { goalSeries, insightFacts } from '../../src/lib/agents/scorecard-ops.js';
import { readFrontmatter, writeFrontmatter } from '../../src/lib/frontmatter.js';
import type { InsightCache, InsightManifest, Render, Series } from '../../src/lib/lab/types.js';

const DAY = '2026-12-12';
const NOW = Date.parse('2026-12-12T12:00:00Z');
const parts = (rows: Record<string, number>): Series[] => Object.entries(rows).map(([name, v]) => ({ name, points: [{ t: DAY, v }] }));

function manifest(render: Render, title: string, over: Partial<InsightManifest> = {}): InsightManifest {
  return {
    slug: 'card', title, description: null, category: null, group: null, render, size: null, width: null, height: null,
    source: null, refresh: { ttl_minutes: 1440 }, tweaks: [], tweaks_from: null, binding: null, credentials_used: [], unit: null, path: '/x/card.md', body: '', ...over,
  };
}

/** What an older version wrote: `latest` is the first part's. */
function oldCache(series: Series[], unit: string | null, over: Partial<InsightCache> = {}): InsightCache {
  return {
    slug: 'card', fetchedAt: new Date(NOW - 60_000).toISOString(), tweaks: {}, granularity: 'daily', unit, series,
    latest: series[0]?.points.at(-1)?.v ?? null, error: null, errorAt: null, scriptHash: null, ...over,
  };
}

const EXPENSES = parts({ Rent: 2100, Salaries: 1650, Tools: 940, Travel: 610 });

describe('parts of one whole', () => {
  it('a pie reads its total, from an old cache too', () => {
    const h = pickHeadline(manifest('pie', 'Expenses by type'), oldCache(EXPENSES, '$'));
    expect(h).toMatchObject({ kind: 'total', value: 5300, part: null, parts: 4 });
    expect(headlineText(h, '$', '—')).toBe('5300 $');
  });

  it('a pie of counts, and a pie with no unit', () => {
    expect(pickHeadline(manifest('pie', 'Visitors by source'), oldCache(parts({ Search: 420, Ads: 260 }), 'people')).value).toBe(680);
    expect(pickHeadline(manifest('pie', 'Traffic sources'), oldCache(parts({ Search: 420, Ads: 260 }), null)).value).toBe(680);
  });

  it('bars that split an amount or a count', () => {
    expect(pickHeadline(manifest('bar', 'Spend by channel'), oldCache(parts({ Search: 40, Social: 60 }), 'USD')).value).toBe(100);
    expect(pickHeadline(manifest('bar', 'Signups by channel'), oldCache(parts({ Search: 4, Social: 6 }), 'signups')).value).toBe(10);
  });

  it('negative parts count: a loss reads as a loss', () => {
    const pnl = parts({ Alpha: 672.5, Beta: -79.1, Gamma: -2336.1 });
    expect(pickHeadline(manifest('bar_compare', 'Profit / loss by asset'), oldCache(pnl, '$')).value).toBe(-1742.7);
    expect(pickHeadline(manifest('pie', 'Result by asset'), oldCache(pnl, '$')).value).toBe(-1742.7);
  });

  it('parts named after currencies are parts, not mixed units', () => {
    expect(pickHeadline(manifest('pie', 'Assets (EUR)'), oldCache(parts({ Gold: 100, Try: 20, Eur: 30 }), '€')).value).toBe(150);
  });

  it('the trend is the summed points, only where every part has them', () => {
    const two = (a: number, b: number) => [{ t: '2026-11', v: a }, { t: '2026-12', v: b }];
    expect(pickHeadline(manifest('pie', 'Expenses by type'), oldCache([{ name: 'A', points: two(1, 2) }, { name: 'B', points: two(10, 20) }], '$')).points)
      .toEqual([{ t: '2026-11', v: 11 }, { t: '2026-12', v: 22 }]);
    expect(pickHeadline(manifest('pie', 'Expenses by type'), oldCache([{ name: 'A', points: two(1, 2) }, ...parts({ B: 20 })], '$')).points).toHaveLength(1);
  });
});

describe('parts that do not add up keep their name', () => {
  const named: Array<[string, Render, string, string | null, Record<string, number>]> = [
    ['a rate per campaign', 'bar', 'Return by campaign', 'x', { Autumn: 2.6, Summer: 1.8 }],
    ['percent shares, even in a pie', 'pie', 'Share by plan', '%', { Basic: 60, Pro: 40 }],
    ['an average in money', 'bar', 'Average order value by country', '$', { Here: 30, There: 40 }],
    ['a cost per signup', 'bar', 'Cost per signup by channel', '$', { Ads: 30, Mail: 4 }],
    ['a price list', 'bar', 'Price by plan', '$', { Basic: 10, Pro: 20 }],
    ['a unit that is a rate', 'pie', 'Revenue by plan', '$/user', { Basic: 10, Pro: 20 }],
    ['units mixed in the names', 'pie', 'Revenue', null, { revenue_usd: 10, revenue_try: 420 }],
    ['an exchange rate beside revenue', 'table', 'Reconciliation', '$', { 'Exchange rate': 42, Revenue: 900 }],
    ['a budget and what was spent', 'bar', 'Kitchen spending', '$', { Budget: 100, Paid: 80 }],
    ['revenue beside cost', 'bar', 'Revenue and costs', '$', { Revenue: 100, Costs: 80 }],
    ['a part that already is the total', 'pie', 'Expenses by type', '$', { Total: 100, Rent: 60, Tools: 40 }],
    ['bars of something not named as additive', 'bar', 'Teams', 'people', { Red: 3, Blue: 4 }],
    ['stages of one message', 'bar', 'Messages', 'messages', { Sent: 1000, Delivered: 900 }],
    ['stages, said so', 'bar', 'Messages by status', 'messages', { Sent: 1000, Delivered: 900 }],
    ['money that moved in steps', 'bar', 'MRR', '$', { Starting: 100, New: 20 }],
    ['an "All" beside its parts', 'pie', 'Users by plan', 'people', { All: 100, Pro: 80, Basic: 20 }],
    ['lines', 'line', 'Sales', '$', { Daily: 3, 'Seven day': 4 }],
  ];
  it.each(named)('%s', (_what, render, title, unit, rows) => {
    const [first, value] = Object.entries(rows)[0];
    const h = pickHeadline(manifest(render, title), oldCache(parts(rows), unit));
    expect(h).toMatchObject({ kind: 'part', value, part: first });
    expect(headlineText(h, unit, '—')).toContain(`(${first})`);
  });

  it('bars whose parts end in different periods are not one total', () => {
    const series = [{ name: 'Alpha', points: [{ t: '2025', v: -79 }] }, { name: 'Beta', points: [{ t: '2026', v: 10 }] }];
    expect(canSumParts(manifest('bar', 'Profit by asset'), '$', series)).toBe(false);
  });

  it('a raw listing has no single number, unless it feeds an objective', () => {
    const rows = oldCache(parts({ 'Row one': 11, 'Row two': 12 }), 'days');
    expect(pickHeadline(manifest('raw', 'Late rows'), rows)).toMatchObject({ kind: 'none', value: null, part: null });
    expect(pickHeadline(manifest('raw', 'Late rows', { binding: { objective: 'o', value: 'latest' } }), rows).value).toBe(11);
  });

  it('a long or broken name is one short line', () => {
    const h = pickHeadline(manifest('table', 'Rows'), oldCache(parts({ [`a\nb ${'x'.repeat(80)}`]: 1, c: 2 }), null));
    expect(h.part).toMatch(/^a b x+…$/);
    expect(Array.from(h.part!)).toHaveLength(40);
  });
});

describe('explicit bindings, single series and typed payloads', () => {
  it('a series bound by name keeps its value, even in a pie', () => {
    const m = manifest('pie', 'Expenses by type', { binding: { objective: 'o', value: 'series:Tools' } });
    expect(pickHeadline(m, oldCache(EXPENSES, '$', { latest: 940 }))).toMatchObject({ kind: 'part', value: 940, part: 'Tools' });
  });

  it('one series is unchanged and unnamed', () => {
    const h = pickHeadline(manifest('number', 'MRR'), oldCache([{ name: 'mrr', points: [{ t: '1', v: 8 }, { t: '2', v: 9 }] }], '$'));
    expect(h).toMatchObject({ kind: 'single', value: 9, part: null });
    expect(h.points).toHaveLength(2);
    expect(pickHeadline(manifest('number', 'MRR'), oldCache([], null, { latest: 42 })).value).toBe(42);
  });

  it('no data is empty; a dataset without a total has no single number', () => {
    expect(pickHeadline(manifest('pie', 'X'), null).kind).toBe('empty');
    expect(pickHeadline(manifest('pie', 'X'), oldCache([], null)).kind).toBe('empty');
    const typed = oldCache(parts({ A: 1, B: 2 }), null, { latest: null, datasets: { bundle: { datasets: [] } } as never });
    const h = pickHeadline(manifest('app', 'X'), typed);
    expect(h.kind).toBe('none');
    expect(headlineText(h, '$', '—')).toBe('no single number');
    const w = insightHeadline(manifest('app', 'X'), typed, NOW, 1440, NOW);
    expect(w).toMatchObject({ value: null, noNumber: true });
    expect(JSON.stringify(insightFallbackDoc(w))).toContain('No single number');
  });
});

describe('the phone widget', () => {
  it('shows the total, or the part with its name, and shares over the parts', () => {
    const pie = insightHeadline(manifest('pie', 'Expenses by type'), oldCache(EXPENSES, '$'), NOW, 1440, NOW);
    expect(pie).toMatchObject({ value: 5300, part: null, unit: '$', prev: null });
    const bar = insightHeadline(manifest('bar', 'Return by campaign'), oldCache(parts({ Autumn: 2.6, Summer: 1.8 }), 'x'), NOW, 1440, NOW);
    expect(bar).toMatchObject({ value: 2.6, part: 'Autumn', unit: 'x' });
    expect(unitWithPart(bar.unit, bar.part)).toBe('x · Autumn');
    expect(JSON.stringify(insightFallbackDoc(bar))).toContain('x · Autumn');
  });
});

describe('the consumers', () => {
  let project: string;
  let root: string;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'lab-headline-'));
    root = join(project, '_dream_context');
    mkdirSync(join(root, 'lab', 'scripts'), { recursive: true });
    mkdirSync(join(root, 'core', 'objectives'), { recursive: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); rmSync(project, { recursive: true, force: true }); });

  function edit(patch: Record<string, unknown>): void {
    const p = join(root, 'lab', 'insights', 'card.md');
    const { data, content } = readFrontmatter(p) as { data: Record<string, unknown>; content: string };
    writeFrontmatter(p, { ...data, ...patch }, content);
  }
  function insight(render: Render, title: string, unit: string, series: Series[]): void {
    createInsight(root, { slug: 'card', title, render, unit } as never);
    edit({ source: { adapter: 'script', script: { file: 'scripts/card.mjs' } } });
    writeFileSync(join(root, 'lab', 'scripts', 'card.mjs'), `export default async () => ${JSON.stringify(series)};\n`);
    writeCache(root, 'card', oldCache(series, unit));
  }
  const current = () => getObjective(root, 'goal')!.metric!.current;
  function objective(): void {
    createObjective(root, { slug: 'goal', title: 'Goal', metric: { label: 'M', baseline: 0, target: 9000, current: 0, unit: '$' } } as never);
  }

  it('a goal, a watch row and a stat block read the total of an old pie cache without a sync', () => {
    insight('pie', 'Expenses by type', '$', EXPENSES);
    expect(goalSeries(project, 'card')).toMatchObject({ latest: 5300, part: null, points: [{ t: DAY, v: 5300 }] });
    expect(insightFacts(project, 'card', 'card', NOW)).toMatchObject({ latest: 5300, part: null, numeric: true });
    expect(resolveFrame(root, 'card', ['value'])).toMatchObject({ kind: 'value', value: 5300 });
  });

  it('a part that has no total carries its name to them', () => {
    insight('bar', 'Return by campaign', 'x', parts({ Autumn: 2.6, Summer: 1.8 }));
    expect(goalSeries(project, 'card')).toMatchObject({ latest: 2.6, part: 'Autumn' });
    expect(resolveFrame(root, 'card', ['value'])).toMatchObject({ value: 2.6, part: 'Autumn' });
  });

  it('an objective: a named series keeps its value, an unnamed binding gets the total', async () => {
    insight('pie', 'Expenses by type', '$', EXPENSES);
    objective();
    expect(bindInsight(root, 'card', { objective: 'goal', value: 'series:Tools' }).seededCurrent).toBe(940);
    await syncInsight(root, 'card', { force: 'hard' });
    expect(current()).toBe(940);
    expect(bindInsight(root, 'card', { objective: 'goal', value: 'latest' }).seededCurrent).toBe(5300);
    await syncInsight(root, 'card', { force: 'hard' });
    expect(current()).toBe(5300);
    expect(readCache(root, 'card')!.latest).toBe(5300);
  });

  it('a binding whose series is gone writes nothing, never another part', async () => {
    insight('pie', 'Expenses by type', '$', EXPENSES);
    objective();
    edit({ binding: { objective: 'goal', value: 'series:Gone' } });
    await syncInsight(root, 'card', { force: 'hard' });
    expect(current()).toBe(0);
    // One series has no other part to be confused with: it keeps feeding the objective.
    expect(bindingIsMissing(parts({ default: 7 }), { objective: 'goal', value: 'series:Gone' })).toBe(false);
    expect(bindingIsMissing(EXPENSES, { objective: 'goal', value: 'series:Gone' })).toBe(true);
  });
});
