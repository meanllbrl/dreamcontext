/**
 * One Lab insight as a phone widget's headline (insight-widget D2, D3, D6, D9, D12; I2).
 *
 * PURE: the caller reads the manifest and the cache (through the Lab store's contained readers)
 * and the last confirmation time (`lastConfirmedMs`), and this module turns them into the few
 * numbers a widget face draws: the value, its change since the previous point, a short trend, the
 * parts of a chart, and the freshness state. The board item, the Home Screen answer and the
 * fallback doc all come from this one headline, so the phone, the Home Screen and the Lab card
 * show the same number.
 *
 * Nothing from the source (URL, headers, credentials, script path), the error text or the tweaks
 * leaves this module: only titles, numbers, labels the source named (series, step and part names)
 * and times.
 */
import { cutWidgetDoc, WIDGET_LIMITS, type WidgetDoc, type WidgetSize } from '../apps/widget/doc.js';
import { pickHeadline, unitWithPart } from './headline.js';
import type { Granularity, InsightCache, InsightManifest, Render } from './types.js';

export interface InsightPart { label: string; value: number; share?: number }

export interface InsightHeadline {
  render: Render;
  title: string;
  unit: string | null;
  value: number | null;
  /** The part `value` belongs to when the parts have no total ("Autumn"), else null. */
  part: string | null;
  /** There is data, but no single number stands for it. */
  noNumber?: true;
  prev: number | null;
  granularity: Granularity | null;
  /** The last points behind the value (≤ 24), oldest first. */
  points: number[];
  /** Up to 5 series rows (chart renders) or 9 funnel steps; absent when there is nothing to split. */
  parts?: InsightPart[];
  freshness: 'fresh' | 'stale' | 'never';
  failing: boolean;
  /** Minutes since the last confirmation the value is current; null when never synced. */
  ageMin: number | null;
  /** `refresh.auto: false`: never synced on its own, only by a person (↻). */
  manual: boolean;
  /** The last successful fetch (the "son veri" date), or null. */
  lastOkAt: string | null;
}

export const HEADLINE_POINTS = 24;
export const HEADLINE_SERIES_PARTS = 5;
export const HEADLINE_FUNNEL_STEPS = 9;

const CHART_RENDERS: ReadonlySet<Render> = new Set(['bar', 'bar_compare', 'stacked', 'pie', 'heatmap', 'breakdown']);
const TWO_SIZES: ReadonlySet<Render> = new Set(['table', 'raw', 'app']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f\\u2028\\u2029]', 'g');
const label = (v: unknown, max = 40): string => Array.from(String(v ?? '').replace(CONTROL, ' ').trim()).slice(0, max).join('');

/** D2: the sizes a render offers on the phone. */
export function labWidgetSizes(render: Render): WidgetSize[] {
  return TWO_SIZES.has(render) ? ['small', 'medium'] : ['small', 'medium', 'large'];
}

/**
 * The headline of one insight. `confirmedMs` = `lastConfirmedMs(contextRoot, slug, cache)` (NaN
 * when never synced), `ttlMinutes` the insight's TTL, `now` ms.
 */
export function insightHeadline(manifest: InsightManifest, cache: InsightCache | null, confirmedMs: number, ttlMinutes: number, now: number): InsightHeadline {
  const series = Array.isArray(cache?.series) ? cache!.series : [];
  const picked = pickHeadline(manifest, cache);
  const pts = picked.points.map((p) => p.v);
  let value = picked.value;
  let prev = pts.length >= 2 ? pts[pts.length - 2] : null;
  let parts: InsightPart[] | undefined;

  const funnel = manifest.render === 'funnel' ? cache?.funnel?.set?.funnels?.[0] : undefined;
  if (funnel && Array.isArray(funnel.steps) && funnel.steps.length) {
    const steps = funnel.steps.slice(0, HEADLINE_FUNNEL_STEPS);
    const top = num(steps[0]?.users) ?? 0;
    value = num(steps[0]?.users);
    prev = num(steps[0]?.prev ?? null);
    parts = steps.map((s) => {
      const v = s.measured === false ? 0 : num(s.users) ?? 0;
      return { label: label(s.label || s.key), value: v, ...(top > 0 ? { share: v / top } : {}) };
    });
  } else if (CHART_RENDERS.has(manifest.render) && series.length > 1) {
    const rows = series.slice(0, HEADLINE_SERIES_PARTS).map((s) => {
      const p = s.points ?? [];
      return { label: label(s.name), value: num(p[p.length - 1]?.v) ?? 0 };
    });
    const total = rows.reduce((a, r) => a + Math.max(0, r.value), 0);
    parts = rows.map((r) => (total > 0 ? { ...r, share: Math.max(0, r.value) / total } : r));
  }

  const fetchedMs = cache?.fetchedAt ? Date.parse(cache.fetchedAt) : Number.NaN;
  const errorMs = cache?.errorAt ? Date.parse(cache.errorAt) : Number.NaN;
  const failing = !!cache?.error && Number.isFinite(errorMs) && (!Number.isFinite(fetchedMs) || errorMs > fetchedMs);
  const confirmed = Number.isFinite(confirmedMs);
  const ageMin = confirmed ? Math.max(0, Math.round((now - confirmedMs) / 60_000)) : null;
  const freshness: InsightHeadline['freshness'] = !confirmed || !Number.isFinite(fetchedMs) ? 'never' : (now - confirmedMs) / 60_000 >= ttlMinutes ? 'stale' : 'fresh';

  return {
    render: manifest.render,
    title: label(manifest.title, 80),
    unit: cache?.unit ?? manifest.unit ?? null,
    value,
    part: picked.part,
    ...(value === null && picked.kind === 'none' ? { noNumber: true as const } : {}),
    prev,
    granularity: cache?.granularity ?? null,
    points: pts.slice(-HEADLINE_POINTS),
    ...(parts && parts.length ? { parts } : {}),
    freshness,
    failing,
    ageMin,
    manual: manifest.refresh?.auto === false,
    lastOkAt: Number.isFinite(fetchedMs) ? new Date(fetchedMs).toISOString() : null,
  };
}

/** D12: amber when failing, or stale/never and not manual; quiet otherwise. */
export function refreshTone(h: Pick<InsightHeadline, 'failing' | 'freshness' | 'manual'>): 'warn' | 'quiet' {
  if (h.failing) return 'warn';
  return h.freshness !== 'fresh' && !h.manual ? 'warn' : 'quiet';
}

/** A number as an old script draws it: grouped, at most one decimal. */
function plain(v: number): string {
  const r = Math.round(v * 10) / 10;
  return r.toLocaleString('tr-TR', { maximumFractionDigits: 1 });
}

const SINCE: Readonly<Record<Granularity, string>> = { daily: 'dünden', weekly: 'geçen hafta', monthly: 'geçen ay' };

/** What stands beside the figure: "$", "x · Autumn", or that there is no single number. */
export function figureLabel(h: Pick<InsightHeadline, 'unit' | 'part' | 'noNumber'>): string {
  return h.noNumber ? 'No single number' : unitWithPart(h.unit, h.part);
}

/** D11: a size-agnostic doc for a script that does not know `headline` (through the cutter). */
export function insightFallbackDoc(h: InsightHeadline): WidgetDoc {
  const delta = h.value !== null && h.prev !== null ? h.value - h.prev : null;
  const sub = delta === null ? undefined : `${delta > 0 ? '▲' : delta < 0 ? '▼' : '='} ${plain(Math.abs(delta))}${h.granularity ? ` ${SINCE[h.granularity]}` : ''}`;
  const raw: Record<string, unknown> = {
    title: h.title,
    big: { value: h.value === null ? '—' : plain(h.value), ...(figureLabel(h) ? { label: figureLabel(h) } : {}), ...(sub ? { sub } : {}) },
  };
  if (h.points.length >= WIDGET_LIMITS.spark.min) raw.blocks = [{ type: 'spark', points: h.points, tone: 'accent' }];
  const cut = cutWidgetDoc(raw);
  return cut.ok ? cut.doc : { v: 1, title: h.title.slice(0, WIDGET_LIMITS.text.title) };
}
