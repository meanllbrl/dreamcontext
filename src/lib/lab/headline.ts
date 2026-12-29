/**
 * The ONE number of an insight, and what it is the number OF.
 *
 * Every surface that has room for a single number (the session snapshot, `lab list`, `lab show`,
 * the phone and Home Screen widgets, the watch rows, a stat block, the objective an insight feeds)
 * asks this function; none reads `cache.latest` or the first series on its own. The answer comes
 * from the cached series, so a cache written before this rule is right without a new sync.
 *
 *  - `single`: one series, or a typed payload with its own total;
 *  - `total`:  parts of one whole (a pie; bars of an additive amount), summed, negatives included;
 *  - `part`:   parts that cannot be summed: the value of ONE part, and `part` names it;
 *  - `none`:   there is data, but no single number stands for it;
 *  - `empty`:  no data yet.
 *
 * Summing is the exception that has to be earned: anything unclear stays a named part.
 */
import type { Binding, InsightCache, InsightManifest, Series, SeriesPoint } from './types.js';

export type HeadlineKind = 'single' | 'total' | 'part' | 'none' | 'empty';

export interface Headline {
  kind: HeadlineKind;
  value: number | null;
  /** The part the value belongs to (`part` only), one clean line. */
  part: string | null;
  /** How many parts a `total` adds up. */
  parts: number;
  /** The points behind the value, oldest first; for a total, the summed points. */
  points: SeriesPoint[];
}

type HeadlineManifest = Pick<InsightManifest, 'render' | 'binding' | 'unit' | 'title' | 'slug'>;
type HeadlineCache = Pick<InsightCache, 'series'> & Partial<Pick<InsightCache, 'latest' | 'unit' | 'fetchedAt' | 'funnel' | 'matrix' | 'datasets'>>;

const PART_MAX = 40;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const lastOf = (points: readonly SeriesPoint[]): number | null => (points.length > 0 ? points[points.length - 1].v : null);

/** A source's own name as one short line. */
function partName(name: unknown): string {
  // eslint-disable-next-line no-control-regex
  const clean = Array.from(String(name ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029\s]+/g, ' ').trim());
  return clean.length > PART_MAX ? `${clean.slice(0, PART_MAX - 1).join('')}…` : clean.join('');
}

/** The series a binding names (`series:<name>`), or null when it names none or the name is gone. */
export function namedSeries(series: readonly Series[], binding: Binding | null | undefined): Series | null {
  if (!binding?.value.startsWith('series:')) return null;
  const name = binding.value.slice('series:'.length).trim();
  return series.find((s) => s.name === name) ?? null;
}

/** A binding names a series that is not among several: no other one may stand in for it. */
export function bindingIsMissing(series: readonly Series[], binding: Binding | null | undefined): boolean {
  return !!binding?.value.startsWith('series:') && series.length > 1 && namedSeries(series, binding) === null;
}

// ─── Can the parts be summed? ────────────────────────────────────────────────

/** Lower case, no accents, one space between words: the rules below are plain ASCII. */
function plain(text: string | null | undefined): string {
  return String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/g, 'i').replace(/[^a-z0-9%/&]+/g, ' ').trim();
}

const CURRENCY = /^(\$|€|£|₺|¥|₹|₽|us\$|usd|eur|gbp|try|tl|jpy|cny|inr|rub|chf|cad|aud|nzd|sek|nok|dkk|pln|brl|mxn|aed|sar|krw|zar)$/i;
/** "USD/mo" is an amount; "USD/user" is a rate. */
const PER_PERIOD = /\s*\/\s*(mo|month|ay|yr|year|yil|yıl|wk|week|hafta|day|gun|gün)\.?$/i;
/** Units that count events; with a split in the title, their bars are amounts. */
const EVENTS = /^(signups?|registrations?|orders?|sales|clicks?|views?|visits?|sessions?|downloads?|installs?|tickets?|messages?|tiklama|siparis|kayit|satis|indirme|goruntulenme|mesaj)$/;
const RATE_UNIT = /%|\/|^(x|×|kat|pp|bps|bpm)$|percent|yuzde|\b(oran|ratio|rate|roas|score|skor|puan|points?|avg|average|ort|ortalama)\b/;
/** Words of a rate or an average, in the title or in a part's name. */
const RATE_WORDS = /%|\b(percent(age)?|yuzde\w*|rates?|ratios?|oran(i|lar|lari)?|avg|average|mean|median|medyan|ort|ortalama\w*|roas|roi|ctr|cvr|arpu|arppu|aov|cac|cpa|cpc|cpm|cpi|cpl|ltv|per|basina|basi)\b/;
const RATE_TITLE = /\b(prices?|pricing|fiyat\w*|conversion|donusum\w*|retention|tutma|score|skor|puan|vs|versus)\b/;
/** A part that already holds the others. */
const WHOLE_NAME = /\b(total|toplam\w*|subtotal|overall|cumulative|kumulatif)\b|^(all|everyone|everything|tum|tumu|hepsi)$/;
/** The card says its bars split one amount ("by channel"), and not into stages or periods, which overlap. */
const SPLIT_TITLE = /\b(by|breakdown|split|distribution|dagilim\w*|kirilim\w*|gore|bazinda)\b/;
const STAGE_TITLE = /\bby (the )?(status|state|stage|step|movement|window|period|cohort|day|week|month|quarter|year)\b|\b(durum|asama|adim|donem|gun|hafta|ay|yil)\w* (gore|bazinda)\b/;
/** Bars also draw things side by side (a budget and what was spent, this month and the last). */
const SIDE_BY_SIDE = /\b(net|gross|brut|unique|budget|butce\w*|target|hedef\w*|goal|planned|forecast|tahmin\w*|actual|gerceklesen|previous|prev|last|this|current|onceki|gecen|bu|remaining|kalan)\b/;
const PERIOD_NAME = /^(\d{4}( (q[1-4]|w?\d{1,2}))?|q[1-4]( \d{4})?|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ocak|subat|mart|nisan|mayis|haziran|temmuz|agustos|eylul|ekim|kasim|aralik)[a-z]*( \d{2,4})?)$/;
/** What a bar chart must say it draws before its bars are added up. */
const ADDITIVE_TITLE = /\b(revenues?|income|sales|expenses?|costs?|spend|spending|profits?|loss|losses|p&l|pnl|debts?|mrr|arr|payments?|refunds?|gelir\w*|ciro\w*|satis\w*|gider\w*|harcama\w*|maliyet\w*|kar|kari|karlar|zarar\w*|k\/z|borc\w*|odeme\w*|iade\w*)\b/;
const MONEY_KINDS = [
  /\b(revenues?|income|sales|gelir\w*|ciro\w*|satis\w*)\b/,
  /\b(expenses?|costs?|spend|spending|gider\w*|harcama\w*|maliyet\w*)\b/,
  /\b(profits?|loss|losses|margin|kar|kari|zarar\w*)\b/,
];

/** The unit a part's own name ends with: "revenue_usd", "Revenue (TRY)", "open rate %". */
function unitInName(name: string): string | null {
  const m = /(?:[_\s(·:-]\(?)(usd|eur|gbp|try|tl|days?|gun|gün|hours?|saat|\$|€|£|₺)\)?\s*$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : null;
}

function isMoney(unit: string): boolean {
  return CURRENCY.test(unit.replace(PER_PERIOD, '').trim());
}

/**
 * Whether the latest values of these series add up to something true. A pie says so by its form
 * (parts of one whole); bars only when the card names an additive amount; every other render
 * (a table of metrics, lines, raw rows) never.
 */
export function canSumParts(manifest: Pick<InsightManifest, 'render' | 'title' | 'slug'>, unit: string | null, series: readonly Series[]): boolean {
  const pie = manifest.render === 'pie';
  if (!pie && manifest.render !== 'bar' && manifest.render !== 'bar_compare' && manifest.render !== 'stacked') return false;
  const u = (unit ?? '').trim();
  const money = isMoney(u);
  if (u && !money && RATE_UNIT.test(plain(u) || u)) return false;

  const title = `${plain(manifest.title)} | ${plain(manifest.slug)}`;
  if (RATE_WORDS.test(title) || RATE_TITLE.test(title)) return false;
  const names = series.map((s) => plain(s.name));
  if (names.some((n) => RATE_WORDS.test(n) || WHOLE_NAME.test(n))) return false;
  if (new Set(series.map((s) => unitInName(s.name))).size > 1) return false;
  if (pie) return true;

  if (!SPLIT_TITLE.test(title) || STAGE_TITLE.test(title)) return false;
  if (!(money && ADDITIVE_TITLE.test(title)) && !EVENTS.test(plain(u))) return false;
  if (names.some((n) => SIDE_BY_SIDE.test(n) || PERIOD_NAME.test(n))) return false;
  if (MONEY_KINDS.filter((k) => names.some((n) => k.test(n))).length > 1) return false;
  // A bar that ended in an earlier period is not part of the latest one.
  const ends = new Set(series.map((s) => s.points[s.points.length - 1]?.t));
  return ends.size === 1;
}

/** Binary noise off a sum: 0.1 + 0.2 reads 0.3. */
const tidy = (v: number): number => Number(v.toPrecision(12));

/** The parts added up over time: only where every part has the same point, else the latest alone. */
function sumPoints(series: readonly Series[]): SeriesPoint[] {
  const total = tidy(series.reduce((a, s) => a + s.points[s.points.length - 1].v, 0));
  const end = series[0].points[series[0].points.length - 1].t;
  const rest = series.slice(1).map((s) => new Map(s.points.map((p) => [p.t, p.v])));
  const aligned = series.every((s) => s.points.length === series[0].points.length && s.points[s.points.length - 1].t === end);
  if (!aligned || !series[0].points.every((p) => rest.every((m) => m.has(p.t)))) return [{ t: end, v: total }];
  return series[0].points.map((p) => ({ t: p.t, v: tidy(rest.reduce((a, m) => a + (m.get(p.t) as number), p.v)) }));
}

// ─── The headline ────────────────────────────────────────────────────────────

const EMPTY: Headline = { kind: 'empty', value: null, part: null, parts: 0, points: [] };

export function pickHeadline(manifest: HeadlineManifest, cache: HeadlineCache | null | undefined): Headline {
  if (!cache) return EMPTY;
  const latest = finite(cache.latest) ? cache.latest : null;
  const series: Series[] = (Array.isArray(cache.series) ? cache.series : []).map((s) => ({
    name: s?.name ?? '',
    points: (Array.isArray(s?.points) ? s.points : []).filter((p) => finite(p?.v)),
  }));

  // A typed payload states its own total; its synthesized series are rows, never a trend.
  if (cache.datasets || cache.matrix) {
    if (latest === null) return { ...EMPTY, kind: series.some((s) => s.points.length > 0) ? 'none' : 'empty' };
    return { kind: 'single', value: latest, part: null, parts: 0, points: [{ t: String(cache.fetchedAt ?? '').slice(0, 10), v: latest }] };
  }
  const funnels = cache.funnel?.set?.funnels;
  if (Array.isArray(funnels) && funnels.length > 0) {
    if (latest === null) return EMPTY;
    const points = series[0]?.points ?? [];
    if (funnels.length === 1) return { kind: 'single', value: latest, part: null, parts: 0, points };
    return { kind: 'part', value: latest, part: partName(funnels[0].name || funnels[0].id), parts: 0, points };
  }

  if (series.length <= 1) {
    const points = series[0]?.points ?? [];
    const value = latest ?? lastOf(points);
    return value === null ? EMPTY : { kind: 'single', value, part: null, parts: 0, points };
  }

  const bound = namedSeries(series, manifest.binding);
  if (!bound) {
    const filled = series.filter((s) => s.points.length > 0);
    if (filled.length > 0 && canSumParts(manifest, cache.unit ?? manifest.unit ?? null, filled)) {
      const points = sumPoints(filled);
      return { kind: 'total', value: lastOf(points), part: null, parts: filled.length, points };
    }
  }
  // Raw rows are a listing, not a metric: which row comes first means nothing, and its name may be a
  // person's. Only an insight that feeds an objective keeps handing over its first row.
  if (manifest.render === 'raw' && !manifest.binding && series.some((s) => s.points.length > 0)) return { ...EMPTY, kind: 'none' };
  const one = bound ?? series[0];
  const value = lastOf(one.points);
  if (value === null) return { ...EMPTY, kind: series.some((s) => s.points.length > 0) ? 'none' : 'empty' };
  return { kind: 'part', value, part: partName(one.name) || '1', parts: 0, points: one.points };
}

/** The unit slot of a surface: "x · Autumn", "$", or '' (the part's name travels with the number). */
export function unitWithPart(unit: string | null | undefined, part: string | null | undefined): string {
  return [unit, part].filter(Boolean).join(' · ');
}

/** The headline as one piece of a text line: "5300 $", "2.6 x (Autumn)", "no single number". */
export function headlineText(h: Headline, unit: string | null | undefined, empty: string): string {
  if (h.kind === 'none') return 'no single number';
  if (h.value === null) return empty;
  return `${h.value}${unit ? ` ${unit}` : ''}${h.part ? ` (${h.part})` : ''}`;
}
