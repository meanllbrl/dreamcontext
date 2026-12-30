/**
 * Lab (analytics insights) — shared types.
 *
 * An INSIGHT is a curated metric (never a raw data dump) backed by an external
 * source: any HTTP JSON API or a local custom script. Manifests live at
 * `_dream_context/lab/insights/<slug>.md` (frontmatter config + `## Meaning`
 * prose); post-rollup snapshots at `_dream_context/lab/cache/<slug>.json`.
 *
 * This mirrors the objectives subsystem (objectives-store.ts) — markdown-first,
 * recall-indexed, dashboard-renderable — with a sync engine layered on top.
 */

import type { PresetId } from './presets.js';

/** A single time/value observation. */
export interface SeriesPoint {
  /** Time key: YYYY-MM-DD (daily), YYYY-Www (weekly), or YYYY-MM (monthly). */
  t: string;
  v: number;
}

/** A named, granularity-capped series (post-rollup). */
export interface Series {
  name: string;
  points: SeriesPoint[];
}

/** A named series of RAW (un-aggregated, un-capped) points straight from an adapter. */
export interface RawSeries {
  name: string;
  points: SeriesPoint[];
}

/** How a bucket of same-period points collapses to one value. */
export type Agg = 'last' | 'sum' | 'mean' | 'max';

/** Time resolution of a rolled-up series. */
export type Granularity = 'daily' | 'weekly' | 'monthly';

/** The dashboard render modes — the SINGLE source of truth for the render list:
 *  the CLI `--render` enum, doctor's validation, the lenient manifest read and
 *  the dashboard's chart registry (mirrored + drift-tested) all derive from it.
 *  Adding a render = one entry here + one component + one registry entry.
 *
 *  All of them read the cached `Series[]` (`funnel`/`breakdown`/`app` read
 *  their own typed cache entries — `cache.funnel` / `cache.matrix` /
 *  `cache.app`+`cache.datasets` — with the series as synthesized fallback);
 *  `funnel` and `app` are multi-page renders (`funnel`'s card routes to
 *  `/lab/<slug>` overview + `/lab/<slug>/f/<id>`; `app`'s to `/lab/<slug>` +
 *  `/lab/<slug>/p/<pageId>`). `breakdown` (matrix/v1) is DEPRECATED as an
 *  authoring path in favor of `app` + dataset/v1 — existing breakdown
 *  insights are grandfathered and keep rendering (tasks-and-features.md). */
export const RENDERS = [
  'number',
  'line',
  'pie',
  'raw',
  'funnel',
  'bar',
  'bar_compare',
  'stacked',
  'table',
  'heatmap',
  'breakdown',
  'app',
] as const;
export type Render = (typeof RENDERS)[number];

/** Optional manifest override for how much board a card takes: `s`/`m` = one
 *  column, `l` = two. Absent = the render's own default span decides.
 *
 *  ⚠ `size` ONLY EVER MEANT WIDTH, and that is the bug it grew into: a card marked `l`
 *  got two columns and the SAME fixed body height as every other card, so a tall render
 *  (an app tile with a control row + stat row + table) was clipped into an inner
 *  scrollbar no matter what the author asked for. `width`/`height` below split the two
 *  axes. `size` is kept and still works — it is the fallback when neither is given. */
export const INSIGHT_SIZES = ['s', 'm', 'l'] as const;
export type InsightSize = (typeof INSIGHT_SIZES)[number];

/** How many board columns the card spans. 3 is the practical ceiling: the grid's
 *  tracks are `minmax(280px, 1fr)`, so a 3-span card needs ~900px of board before the
 *  span is granted at all (below that it silently falls back — see LabBoard.css). */
export const INSIGHT_WIDTHS = [1, 2, 3] as const;
export type InsightWidth = (typeof INSIGHT_WIDTHS)[number];

/** Card BODY height ceiling. Not a fixed height — a ceiling: a short body still
 *  shrinks to its content, and anything past the ceiling scrolls inside the card
 *  exactly as it does today. `m` is the historical 280px, so an insight that names
 *  nothing renders byte-identically to before. */
export const INSIGHT_HEIGHTS = ['s', 'm', 'l', 'xl'] as const;
export type InsightHeight = (typeof INSIGHT_HEIGHTS)[number];

/** Tweak kinds. There is NO `range` type: a relative range is an `enum` tweak
 *  whose key is `range`; an explicit range is two `date` tweaks (`from`/`to`). */
export const TWEAK_TYPES = ['enum', 'date', 'string'] as const;
export type TweakType = (typeof TWEAK_TYPES)[number];

/** A declared, user-editable knob on an insight (feeds `{{tweak:key}}`). */
export interface TweakDecl {
  key: string;
  type: TweakType;
  label?: string;
  /** Allowed values (enum only). */
  options?: string[];
  /** Default value when none is set. */
  default?: string;
  /** The currently-set value (persisted by `writeInsightTweaks`). */
  value?: string;
}

/** JSON-path extraction config for the generic-HTTP adapter. */
export interface ExtractConfig {
  /** Dot/bracket path to the array of rows (e.g. `data.results`). */
  seriesPath: string;
  /** Row field that names the series — splits multi-series (A/B). null = single. */
  seriesKey: string | null;
  /** Row field for the time key. */
  x: string;
  /** Row field for the value. */
  y: string;
  agg: Agg;
}

export interface HttpSource {
  adapter: 'http';
  /** May contain `{{tweak:key}}` / `{{cred:key}}` placeholders. */
  endpoint: string;
  method: 'GET' | 'POST';
  /** Header values may contain `{{cred:key}}`. */
  headers: Record<string, string>;
  /** POST body template — MUST resolve to valid JSON. null for GET. */
  body: string | null;
  extract: ExtractConfig;
}

export interface ScriptSource {
  adapter: 'script';
  /** `scripts/<slug>.mjs` relative to `lab/`; exports `default async (ctx) => RawSeries[]`. */
  file: string;
}

export type InsightSource = HttpSource | ScriptSource;

/**
 * Optional upstream-freshness probe for an `http` insight (`refresh.freshness`).
 * A cheap request that answers "has the source changed?" with a MARKER (a
 * last-modified stamp, a row count, a version) so a sync can skip the full
 * fetch when the marker and the request fingerprint (`queryKey`) are unchanged.
 *
 * Resolved through the adapter's own `{{tweak:*}}`/`{{cred:*}}` placeholder
 * path. Credentials (placeholders, literal secrets, and the source's own
 * headers) only ever go to the SAME origin as the source endpoint, compared
 * AFTER placeholder resolution; a cross-origin probe carrying a credential is
 * refused (the sync falls back to a full fetch). Script insights probe through
 * an optional `export async function freshness(ctx)` instead.
 */
export interface HttpFreshnessProbe {
  /** May contain `{{tweak:key}}` / `{{cred:key}}` placeholders. */
  url: string;
  method: 'GET' | 'POST';
  /** Probe-only headers; absent = the source's headers (same origin only). */
  headers: Record<string, string> | null;
  /** POST body template — must resolve to JSON. null for GET. */
  body: string | null;
  /** Dot/bracket paths into the probe response. */
  extract: { marker: string; asOf: string | null; note: string | null };
}

/** The manifest's refresh policy. */
export interface RefreshConfig {
  ttl_minutes: number;
  /**
   * `false` = an open board never syncs this insight on its own (a slow or paid
   * source); only a person does (Refresh, Sync board, `lab sync --force`).
   * Absent = automatic, as always.
   */
  auto?: false;
  /** Optional http freshness probe (see HttpFreshnessProbe), else absent. */
  freshness?: HttpFreshnessProbe | null;
}

/**
 * The optional data-pull step (`pull:` in the manifest). A pull script refreshes
 * the LOCAL copy an insight's source reads (e.g. `lab/data/*.json`), so a sync
 * first runs it, then fetches. `file` is relative to `lab/` and must stay inside
 * the brain (no symlink, no path outside the brain root).
 */
export interface PullConfig {
  /** Path relative to `lab/` (`.mjs`, `.js`, `.cjs` or `.sh`). Empty = malformed. */
  file: string;
  /** Wall-clock ceiling for one pull run, in seconds. */
  timeout_seconds: number;
}

/**
 * What the source said about its own freshness at the last REAL fetch, stored
 * in the synced cache. `checkedAt` is deliberately NOT here: probe checks are
 * per machine and live in the machine-local sidecar `state/.lab-freshness.json`,
 * so an unchanged probe never dirties the brain-synced cache file.
 */
export interface SourceFreshness {
  /** ≤ 256 chars, already passed through `redactSecrets`. */
  marker: string;
  /** When the upstream data is "as of" (plain text), or null. */
  asOf: string | null;
  /** A short human note from the source (plain text, never markup), or null. */
  note: string | null;
  /** Fingerprint of the request that produced the cache (tweaks + window + source/script hash). */
  queryKey: string;
}

/** A source's freshness answer before the engine normalizes it. */
export interface RawFreshness {
  marker?: unknown;
  asOf?: unknown;
  note?: unknown;
}

/** Optional binding that writes a bound objective's KR `metric.current` on sync. */
export interface Binding {
  objective: string;
  /** `latest` → the insight's headline (`headline.ts`: a total, or the first series); `series:<name>` → that series' last point. */
  value: string;
}

/** The parsed manifest for one insight. */
export interface InsightManifest {
  slug: string;
  title: string;
  description: string | null;
  /** Top-level dashboard category (side-menu tab, e.g. "Marketing"), or null. */
  category: string | null;
  /** Dashboard section grouping, or null (renders under "Ungrouped"). */
  group: string | null;
  render: Render;
  /** Board footprint override, or null (the render's default span wins).
   *  Legacy single axis — `width`/`height` take precedence when present. */
  size: InsightSize | null;
  /** Explicit column span, or null (falls back to `size`, then the render default). */
  width: InsightWidth | null;
  /** Explicit body-height ceiling, or null (falls back to `size`, then `m`). */
  height: InsightHeight | null;
  /** null when the `source:` block is malformed (read stays lenient). */
  source: InsightSource | null;
  refresh: RefreshConfig;
  /** The data-pull step a sync runs before fetching, or null (none declared). */
  pull?: PullConfig | null;
  tweaks: TweakDecl[];
  /**
   * `tweaks_from: <slug>`: this insight shares that insight's date window. A window change on
   * any member of the group (the source or a follower) is written to all of them
   * (`writeWindowTweaks`), so cards derived from one source never show different windows.
   * Null when absent, or when it names itself.
   */
  tweaks_from: string | null;
  binding: Binding | null;
  credentials_used: string[];
  unit: string | null;
  /** A ready-made card layout this insight derives as (`preset: funnel-explorer`), or null. */
  preset?: PresetId | null;
  /** The language a preset card speaks (`locale: tr`), or null (English). The explorer
   *  carries its own locale: the dashboard has no global language setting. */
  locale?: 'en' | 'tr' | null;
  /** Absolute path of the manifest file. */
  path: string;
  /** The `## Meaning` prose (recall-indexed). */
  body: string;
}

/** One entry in the bounded per-insight sync history (real runs only — TTL
 *  "fresh" skips don't append; nothing changed). */
export interface SyncEvent {
  /** ISO timestamp of the run. */
  at: string;
  status: 'ok' | 'failed';
  /** The bound value produced by an ok run, null on failure. */
  latest: number | null;
  granularity: Granularity | null;
  /** Redacted error message (failed runs only). */
  error: string | null;
}

// ─── Funnel-set payload (`render: funnel`) ──────────────────────────────────
//
// An adapter for a funnel insight returns ONE funnel-set object (not Series[]):
// `{ kind: 'funnel-set/v1', dimensions, funnels: [{ id, name, meta, metrics,
// steps, segments? }] }`. The engine validates + caps it (see funnel.ts) and
// stores it in `cache.funnel`, synthesizing legacy `series` from step users so
// every series consumer (latest, snapshot, KR binding) keeps working. Legacy
// `Series[]` payloads under `render: funnel` stay valid — they skip `cache.funnel`
// and the dashboard renders the compact bar fallback.

/** Format hint for a funnel metric column (drives table cell rendering). */
export type FunnelMetricFormat = 'count' | 'pct' | 'usd' | 'x' | 'seconds' | 'number';

/** One overview-table metric value on a funnel. */
export interface FunnelMetricValue {
  v: number | null;
  format: FunnelMetricFormat;
  /** Column label override (else the key is prettified). */
  label?: string;
  /** Previous equal-length period value — adapter-provided; wins over history-derived deltas. */
  prev?: number | null;
  /** False when the value could not be measured (e.g. a broken denominator). Default true. */
  measured?: boolean;
  /** Why it is not measured (<= 200 chars). */
  reason?: string;
}

/** One day of a funnel's (or segment's) metric trend. Keys must exist in the funnel's `metrics`. */
export interface FunnelDay {
  /** `YYYY-MM-DD`. */
  t: string;
  /** metric key → value that day (null = no value). */
  m: Record<string, number | null>;
}

/** How a step's count was obtained: counted by the source, or rate × first-step users. */
export type FunnelStepBasis = 'measured' | 'derived';

/** Which input won a ladder-derived bound: the book value or the level's own percentile. */
export type BandSourceKind = 'book' | 'own';

/** A payment cohort; cells of different cohorts are never mixed. */
export type FunnelPaymentCohort = 'first' | 'renewal' | 'all';

/**
 * A key of `hints` / `unmeasured`: a contract part (`daily`, `weekly`,
 * `segments`, `intersections`, `payment`, `access`), `dim:<dimension key>` or
 * `metric:<metric key>`. The grammar is enforced at parse.
 */
export type FunnelPartKey = string;

/** One step in a funnel. Array ORDER is step order; `key` aligns steps across
 *  funnels (compare) and periods (deltas) — never align by index. */
export interface FunnelStep {
  key: string;
  label: string;
  users: number;
  /** Previous-period users (adapter-provided; optional). */
  prev?: number | null;
  /** Median seconds from the previous step (reserved for arc labels; optional). */
  median_seconds?: number | null;
  /** `derived` = rate × first-step users (labelled on screen). Default `measured`. */
  basis?: FunnelStepBasis;
  /** False = the step is not measured for this funnel: drawn "not measured",
   *  never 0, skipped by drop math. Its `users` is stored as 0. Default true. */
  measured?: boolean;
  /** Why the step is not measured (<= 200 chars). */
  reason?: string;
  /** The only dimensions this step can be broken down by (declared dimension
   *  keys). A filter on any other dimension makes the step not measured there,
   *  never 0. Absent = every dimension; `[]` = none (the total only). */
  dims?: string[];
}

/** A reading trap or note, shown once on screen, one line each. */
export interface FunnelNote {
  /** The note (<= 200 chars). */
  text: string;
  /** Short badge, e.g. "C1" (<= 16 chars). */
  code?: string;
  /** `trap` (a reading trap) or `info`. Default `trap`. */
  level?: 'trap' | 'info';
  /** Step keys, metric keys or `dim:<key>` this note concerns (<= 16). */
  keys?: string[];
}

/** The window a set describes, from the snapshot (not the range tweak). YYYY-MM-DD. */
export interface FunnelWindow {
  from: string;
  to: string;
  prev_from?: string;
  prev_to?: string;
}

/** Where the numbers came from, shown once in the explorer header. */
export interface FunnelProvenance {
  /** e.g. "Funnel Analysis via KB MCP" (<= 120 chars). */
  source: string;
  /** ISO time of the pull. */
  pulled_at?: string;
  /** The source's own freshness words (<= 64 chars). */
  freshness?: string;
  /** Applied filters as display strings (<= 8, each <= 120 chars). */
  filters?: string[];
}

/** A rate metric defined by two step keys: lets the engine show k/n under a small denominator. */
export interface FunnelRateDef {
  num: string;
  den: string;
}

/** An axis combination the source was asked for, and the user floor it applied. */
export interface FunnelIntersection {
  /** Declared dimension keys. */
  dims: string[];
  min_users?: number;
}

/** One benchmark ladder stage (higher is better). */
export interface FunnelLadderStage {
  /** The metric key this stage judges. */
  metric: string;
  /** Book (reference) floor / target in the metric's own unit. */
  book_floor?: number;
  book_target?: number;
  /** Where the book comes from (<= 64 chars). */
  book_source?: string;
}

/** The benchmark ladder: per-stage inputs the engine turns into hybrid bands. */
export interface FunnelLadder {
  stages: FunnelLadderStage[];
  /** Usable weeks a level needs before it gets its own percentiles. Default 4. */
  min_weeks?: number;
  /** A week counts only with at least this many users. Default 300. */
  min_week_users?: number;
  /** Most recent usable weeks kept. Default 12. */
  max_weeks?: number;
}

/** One week of history (INPUT ONLY: consumed at sync to derive bands, never stored). */
export interface FunnelWeek {
  /** Week start, YYYY-MM-DD. */
  t: string;
  users: number;
  m: Record<string, number | null>;
}

/** One payment cell: attempts and declines for one selection and cohort. */
export interface FunnelPaymentCell {
  /** `{}` = the funnel total; else one value per dimension. */
  dims: Record<string, string>;
  /** Default `all`. */
  cohort?: FunnelPaymentCohort;
  attempts: number;
  declines: number;
  /** Reason key -> declines with that reason. */
  reasons?: Record<string, number>;
}

/** A funnel's (or the whole set's) payment attempts and declines. */
export interface FunnelPayment {
  cells: FunnelPaymentCell[];
  /** False = payment is not measured here; shown with the reason. Default true. */
  measured?: boolean;
  reason?: string;
}

/** A named decline reason. */
export interface FunnelPaymentReason {
  key: string;
  label: string;
  note?: string;
}

/** One stage of the access ladder (did the payer reach the product). */
export interface FunnelAccessStage {
  key: string;
  label: string;
}

/** One access row: everyone, a funnel, or one dimension value. */
export interface FunnelAccessRow {
  funnel?: string;
  dims?: Record<string, string>;
  /** Stage key -> users who reached it (null = not measured for this row). */
  counts: Record<string, number | null>;
}

/** The optional access ladder. */
export interface FunnelAccess {
  /** 1..8 stages; the first is the base. */
  stages: FunnelAccessStage[];
  rows: FunnelAccessRow[];
  /** When the status was read (the cohort comes from the window). */
  as_of?: string;
}

/** One segment. In `cells` mode (default) a disjoint cell (client-mode
 *  filters/breakdowns): cells must not overlap, for any dimension value combination
 *  there is at most one cell. In `lookup` mode its own measured path for an exact
 *  selection (see `FunnelSet.segment_mode`). */
export interface FunnelSegment {
  /** dimension key → value for this cell (e.g. { language: 'en' }). */
  dims: Record<string, string>;
  users: number;
  /** May be empty when `measured` is false. */
  steps: { key: string; users: number }[];
  /** False = not measured, which is not zero: never added to a cells sum. Default true. */
  measured?: boolean;
  /** Why it is not measured (<= 200 chars). */
  reason?: string;
  /** The segment's own current/prev metric values. */
  metrics?: Record<string, FunnelMetricValue>;
  /** The segment's own bands; absent = inherits the set's `benchmarks`. */
  benchmarks?: Record<string, FunnelBenchmark>;
  /** The segment's own daily trend (max 92 days). */
  daily?: FunnelDay[];
}

/** A declared breakdown/filter dimension. */
export interface FunnelDimension {
  key: string;
  label: string;
  /** `client` = segments carried in the payload, filtering is instant;
   *  `refetch` = the chosen value is written into a tweak and the insight re-syncs. */
  mode: 'client' | 'refetch';
  /** refetch mode: the tweak key the chosen value is written into (defaults to `key`). */
  tweak?: string;
  /** Declared values (with user counts when known) — drives the filter chips. */
  values?: { value: string; count?: number }[];
}

/** One funnel in a funnel-set. */
export interface FunnelDef {
  id: string;
  name: string;
  /** Free-form context shown in the detail rail (product, url, hypothesis, …). */
  meta: Record<string, string>;
  /** Overview-table columns, format-hinted. Key order is column order. */
  metrics: Record<string, FunnelMetricValue>;
  steps: FunnelStep[];
  segments?: FunnelSegment[];
  /** Daily metric trend, oldest first (max 92 days; the last 92 are kept). */
  daily?: FunnelDay[];
  /** Reading traps and notes for this funnel (<= 8). */
  notes?: FunnelNote[];
  /** This funnel's own bands (ladder output, or set by hand); absent = inherits the set's. */
  benchmarks?: Record<string, FunnelBenchmark>;
  /** Payment attempts, declines and reasons for this funnel. */
  payment?: FunnelPayment;
  /** Part key -> why THIS funnel lacks that part (<= 16). */
  unmeasured?: Record<FunnelPartKey, string>;
  /** Weekly history for this funnel's own percentiles. INPUT ONLY, never stored. */
  weekly?: FunnelWeek[];
}

/** Optional per-metric benchmark thresholds (colors rate cells; off when absent). */
export interface FunnelBenchmark {
  /** Below this → critical tint. */
  floor?: number;
  /** At/above this → good tint. */
  target?: number;
  /** Where the floor comes from (<= 64 chars). */
  floor_source?: string;
  /** Where the target comes from (<= 64 chars). */
  target_source?: string;
  /** Which direction is good. Default 'higher'; 'lower' flips the comparisons. */
  better?: 'higher' | 'lower';
  /** Ladder-derived: which input won the floor. */
  floor_from?: BandSourceKind;
  /** Ladder-derived: which input won the target. */
  target_from?: BandSourceKind;
  /** Ladder-derived: the usable weeks behind the own percentiles. */
  weeks?: number;
}

/** The versioned funnel-set payload an adapter returns for `render: funnel`. */
export interface FunnelSet {
  kind: 'funnel-set/v1';
  dimensions: FunnelDimension[];
  funnels: FunnelDef[];
  /** Metric key that drives the card `latest`, default sort, and preview. */
  primary?: string;
  /** Rows with first-step users below this render de-emphasized ("low sample"). Default 30. */
  low_sample_threshold?: number;
  /** metric key → thresholds. Absent = benchmarks off. */
  benchmarks?: Record<string, FunnelBenchmark>;
  /** `cells` (default) = disjoint cells, summed for a selection; `lookup` = each
   *  segment is its own measured path for an exact selection, looked up, never summed. */
  segment_mode?: 'cells' | 'lookup';
  /** The window the set describes (the snapshot's, not the range tweak). */
  window?: FunnelWindow;
  /** Where the numbers came from. */
  provenance?: FunnelProvenance;
  /** Set-level reading traps and notes (<= 8). */
  notes?: FunnelNote[];
  /** Part key -> how to fill that part when it is absent (<= 24, each <= 200 chars). */
  hints?: Record<FunnelPartKey, string>;
  /** Metric key -> the two step keys it divides (<= 32). */
  rates?: Record<string, FunnelRateDef>;
  /** Axis combinations the source was asked for (<= 16). */
  intersections?: FunnelIntersection[];
  /** Benchmark ladder: per-stage inputs the engine turns into hybrid bands. */
  ladder?: FunnelLadder;
  /** Whole-set weekly history (the total band's own percentiles). INPUT ONLY, never stored. */
  weekly?: FunnelWeek[];
  /** Payment for all funnels together (when the source cannot split by funnel). */
  payment?: FunnelPayment;
  /** Named decline reasons (<= 12). */
  payment_reasons?: FunnelPaymentReason[];
  /** The optional access ladder. */
  access?: FunnelAccess;
}

/** A compact per-sync snapshot kept for deltas/trends (bounded — see funnel.ts). */
export interface FunnelSnapshot {
  /** ISO timestamp of the sync that took this snapshot. */
  at: string;
  /** The resolved date window the snapshot covers. */
  range: { fromISO: string; toISO: string };
  funnels: {
    id: string;
    metrics: Record<string, number | null>;
    steps: { key: string; users: number }[];
  }[];
}

/** What `cache.funnel` stores after a successful funnel sync. */
export interface FunnelCacheEntry {
  set: FunnelSet;
  /** Cap/truncation notices from validation — surfaced, never silent. */
  notices: string[];
  /** The resolved date window this set covers (from the range tweaks). */
  range: { fromISO: string; toISO: string };
}

// ─── Matrix payload (`render: breakdown`) ───────────────────────────────────
//
// An adapter for a breakdown insight returns ONE matrix object (not Series[]):
// `{ kind: 'matrix/v1', dims: [{key,label?}] (1-3), rows: [{ d: {dimKey: value},
// v, n?, prev? }], total?, unit? }`. It carries a DIMENSIONAL snapshot — a pivot
// over 1-3 dimensions — not a time series: the time axis of a breakdown lives in
// `cache.matrixHistory` (one dated snapshot per successful sync). The engine
// validates + caps it (see matrix.ts) and stores it in `cache.matrix`,
// synthesizing legacy `series` from the rows so series consumers keep working.

/** One declared matrix dimension (order = pivot order: rows, columns, filter). */
export interface MatrixDim {
  key: string;
  /** Display label (else the key is prettified). */
  label?: string;
}

/** One cell/row of a matrix: dimension coordinates + value (+ sample size, prev). */
export interface MatrixRow {
  /** dimension key → value for this row (every declared dim key present). */
  d: Record<string, string>;
  v: number | null;
  /** Sample size behind `v` (drives the low-sample de-emphasis). */
  n?: number | null;
  /** Previous equal-length period value — adapter-provided; wins over history. */
  prev?: number | null;
}

/** The grand total across all rows (drives the card `latest` / KR binding). */
export interface MatrixTotal {
  v: number | null;
  n?: number | null;
  prev?: number | null;
}

/** The versioned matrix payload an adapter returns for `render: breakdown`. */
export interface MatrixSet {
  kind: 'matrix/v1';
  /** 1-3 dimensions; order is meaningful (dim1 = pivot rows, dim2 = columns, dim3 = filter chips). */
  dims: MatrixDim[];
  rows: MatrixRow[];
  total?: MatrixTotal;
  /** Value unit override (else the manifest's `unit`). */
  unit?: string;
}

/** A compact per-sync matrix snapshot kept for the date axis (bounded — see matrix.ts). */
export interface MatrixSnapshot {
  /** ISO timestamp of the sync that took this snapshot. */
  at: string;
  /** The resolved date window the snapshot covers. */
  range: { fromISO: string; toISO: string };
  /** The set's dims at snapshot time — lets a dated snapshot re-render as a
   *  real pivot (reports date navigation). Absent on pre-dims snapshots. */
  dims?: MatrixDim[];
  rows: { d: Record<string, string>; v: number | null; n?: number | null }[];
  total?: { v: number | null; n?: number | null };
}

/** What `cache.matrix` stores after a successful breakdown sync. */
export interface MatrixCacheEntry {
  set: MatrixSet;
  /** Cap/truncation notices from validation — surfaced, never silent. */
  notices: string[];
  /** The resolved date window this set covers (from the range tweaks). */
  range: { fromISO: string; toISO: string };
}

// ─── Dataset bundle (`dataset/v1`) ──────────────────────────────────────────
//
// The plural successor to `matrix/v1`: N named tables instead of one, so a
// multi-page app can give each page (or `lab.data(key)` / `lab query
// --dataset`) its own dimensional dataset. Each dataset carries the SAME
// grammar as a matrix/v1 set (dims/rows/total) — dataset.ts delegates each
// one to `parseMatrixSet` (matrix.ts) rather than re-implementing the
// dimensional contract, so there is one grammar for both the singular
// (matrix/v1, grandfathered) and plural (dataset/v1) shapes. A dataset's caps
// are looser (up to 8 dims, no per-dim value collapse — see dataset.ts).

/** One named table in a dataset bundle — identical grammar to `MatrixSet`,
 *  but up to 8 dims: dims past the third are summed by the pivot and sliced
 *  by `lab query --where/--group-by`. */
export interface Dataset {
  key: string;
  /** Display label (else the key is prettified, same as MatrixDim). */
  label?: string;
  dims: MatrixDim[];
  rows: MatrixRow[];
  total?: MatrixTotal;
  /** Value unit override (else the manifest's `unit`). */
  unit?: string;
}

/** The versioned dataset-bundle payload: an adapter's `data` may be one (any
 *  render), and an `app/v1` page may name one via `AppPage.dataset`. */
export interface DatasetBundle {
  kind: 'dataset/v1';
  /** Dataset key `lab.data()` / `lab query` resolve to when none is named. */
  primary?: string;
  datasets: Dataset[];
}

/** A compact per-sync dataset-bundle snapshot kept for the date axis
 *  (bounded — see dataset.ts). The app's time axis, the same role
 *  `matrixHistory` plays for a single matrix/v1 set. */
export interface DatasetSnapshot {
  at: string;
  range: { fromISO: string; toISO: string };
  bundle: DatasetBundle;
}

/** What `cache.datasets` stores after a successful sync whose `data` (or an
 *  `app`-paired dataset) is a dataset/v1 bundle. */
export interface DatasetCacheEntry {
  bundle: DatasetBundle;
  /** Cap/coercion notices from validation — surfaced, never silent. */
  notices: string[];
  /** The resolved date window this bundle covers (from range tweaks). */
  range: { fromISO: string; toISO: string };
}

// ─── App payload (`render: app`) ────────────────────────────────────────────
//
// An adapter for a multi-page insight returns `{ data, app }` (never `app`
// bare — `data` stays mandatory, see the html/v1 hybrid envelope below, which
// `app` extends the same way `html` does). `app` is ONE app/v1 object: an
// ordered list of pages, each a sandboxed html fragment wired to the host via
// a postMessage bridge (dashboard-side — see labAppRuntime.ts). The engine
// validates + caps the SHAPE (see app.ts) and stores it in `cache.app`; it
// never substitutes for `data`, which keeps feeding `latest`, KR bindings,
// `lab show`/`lab query` and the Rule-13 read ladder exactly as it does today.

/** One page of an app/v1 body. `id` is the route segment
 *  (`/lab/<slug>/p/<id>`) and the bridge `navigate` target. */
export interface AppPage {
  id: string;
  title: string;
  /** The page's sandboxed markup — drawn exactly like an html/v1 body. */
  html: string;
  /** Dataset key (from the paired `dataset/v1` bundle) this page's
   *  `lab.data()` resolves to when the author calls it with no key. */
  dataset?: string;
}

/** Markup/script appended around the runtime shim — CSS after the kit
 *  (override-wins-by-order, the labHtmlKit precedent), JS after the shim. */
export interface AppShell {
  style?: string;
  script?: string;
}

/** The versioned app payload an adapter returns for `render: app`. */
export interface AppSpec {
  kind: 'app/v1';
  /** Page id shown at `/lab/<slug>` and, absent `card`, on the board card. */
  entry: string;
  /** Page id override for the CARD body only (defaults to `entry`). */
  card?: string;
  pages: AppPage[];
  shell?: AppShell;
}

/** What `cache.app` stores after a successful app sync. */
export interface AppCacheEntry {
  spec: AppSpec;
  /** Cap/coercion notices from validation — surfaced, never silent. */
  notices: string[];
  /** The resolved date window this spec was built under (from range tweaks). */
  range: { fromISO: string; toISO: string };
}

/** The cached, post-rollup snapshot written after each successful sync. */
export interface InsightCache {
  slug: string;
  /** ISO timestamp of the last SUCCESSFUL fetch (drives TTL staleness). */
  fetchedAt: string;
  /** The resolved tweak values that produced this snapshot. */
  tweaks: Record<string, string>;
  granularity: Granularity;
  unit: string | null;
  series: Series[];
  /** The headline at the last sync, or null. An older cache may hold the first part's value: read it through `pickHeadline`. */
  latest: number | null;
  /** Redacted error message from the last failed sync, or null. */
  error: string | null;
  /** ISO timestamp of the last failure, or null. */
  errorAt: string | null;
  /** sha256 of the custom-script file at last successful run (tripwire), or null. */
  scriptHash: string | null;
  /** Bounded sync history, oldest→newest. Absent on caches written pre-history. */
  history?: SyncEvent[];
  /** Funnel-set snapshot (`render: funnel` with a funnel-set payload only). */
  funnel?: FunnelCacheEntry;
  /** Bounded per-sync funnel snapshots for deltas/trends, oldest→newest. */
  funnelHistory?: FunnelSnapshot[];
  /** Matrix snapshot (`render: breakdown` with a matrix/v1 payload only). */
  matrix?: MatrixCacheEntry;
  /** Bounded per-sync matrix snapshots (the breakdown's time axis), oldest→newest. */
  matrixHistory?: MatrixSnapshot[];
  /** App spec (`render: app` with an app/v1 payload only). */
  app?: AppCacheEntry;
  /** Dataset bundle (a `dataset/v1` data payload — typically an `app`
   *  insight's data half, but the shape is render-agnostic like matrix/v1). */
  datasets?: DatasetCacheEntry;
  /** Bounded per-sync dataset-bundle snapshots (the app's time axis), oldest→newest. */
  datasetHistory?: DatasetSnapshot[];
  /** Optional script-authored card body (html/v1 hybrid) — drawn in a
   *  network-less sandboxed iframe; NEVER a substitute for the typed data. */
  html?: string;
  /** The source's freshness marker at the last real fetch (freshness gate). */
  sourceFreshness?: SourceFreshness;
}

/** Resolved-tweak bundle handed to adapters and the rollup. */
export interface ResolvedTweaks {
  /** key → concrete string value (for `{{tweak:key}}` substitution). */
  values: Record<string, string>;
  /** The concrete time window derived from the range/from/to tweaks. */
  range: { fromISO: string; toISO: string };
  /** Whole days spanned by `range` (drives `deriveGranularity`). */
  spanDays: number;
}

/** Everything an adapter needs to fetch. `fetchImpl` is injected in tests. */
export interface AdapterContext {
  manifest: InsightManifest;
  resolvedTweaks: ResolvedTweaks;
  /** key → secret value (resolved from lab/credentials.json). */
  credentials: Record<string, string>;
  fetchImpl?: typeof fetch;
  /** Freshness-probe budget override in ms (tests); default FRESHNESS_PROBE_TIMEOUT_MS. */
  probeTimeoutMs?: number;
}

/** A raw (pre-validation) funnel-set payload passed through by an adapter.
 *  The engine validates + caps it via `parseFunnelSet` (funnel.ts). */
export type RawFunnelSet = { kind: 'funnel-set/v1' } & Record<string, unknown>;

/** Is this adapter result a funnel-set payload (vs legacy RawSeries[])? */
export function isRawFunnelSet(result: unknown): result is RawFunnelSet {
  return (
    typeof result === 'object' && result !== null && !Array.isArray(result)
    && (result as { kind?: unknown }).kind === 'funnel-set/v1'
  );
}

/** A raw (pre-validation) matrix payload passed through by an adapter.
 *  The engine validates + caps it via `parseMatrixSet` (matrix.ts). */
export type RawMatrixSet = { kind: 'matrix/v1' } & Record<string, unknown>;

/** Is this adapter result a matrix payload (vs legacy RawSeries[])? */
export function isRawMatrixSet(result: unknown): result is RawMatrixSet {
  return (
    typeof result === 'object' && result !== null && !Array.isArray(result)
    && (result as { kind?: unknown }).kind === 'matrix/v1'
  );
}

/** A raw (pre-validation) dataset-bundle payload passed through by an adapter.
 *  The engine validates + caps it via `parseDatasetBundle` (dataset.ts). */
export type RawDatasetBundle = { kind: 'dataset/v1' } & Record<string, unknown>;

/** Is this adapter result a dataset-bundle payload (vs legacy RawSeries[])? */
export function isRawDatasetBundle(result: unknown): result is RawDatasetBundle {
  return (
    typeof result === 'object' && result !== null && !Array.isArray(result)
    && (result as { kind?: unknown }).kind === 'dataset/v1'
  );
}

// ─── html/v1 hybrid + app/v1 envelope ───────────────────────────────────────
//
// A script may return `{ data, html? }` OR `{ data, app? }` instead of a bare
// payload — never both `html` and `app` (one body contract per insight; the
// sync engine rejects the combination loudly). `data` is MANDATORY either way
// and is exactly what a bare return would have been (RawSeries[], funnel-set,
// matrix, or dataset bundle) — the numbers keep feeding snapshots, KR
// bindings, deltas, reports and `lab show`. `html` is an OPTIONAL single card
// body; `app` is an OPTIONAL multi-page body — both are drawn by the
// dashboard in a network-less sandboxed iframe and never replace `data`.

/** Byte cap on a script's optional `html` body — over-cap is a LOUD sync error. */
export const MAX_HTML_BYTES = 300_000;

/** A raw (pre-validation) app-spec payload, passed through inside an
 *  envelope's `app` field. The engine validates + caps it via `parseAppSpec`
 *  (app.ts). */
export type RawAppSpec = { kind: 'app/v1' } & Record<string, unknown>;

/** Is this an app/v1 payload (bare, or as an envelope's `app` field)? */
export function isRawAppSpec(result: unknown): result is RawAppSpec {
  return (
    typeof result === 'object' && result !== null && !Array.isArray(result)
    && (result as { kind?: unknown }).kind === 'app/v1'
  );
}

/** A `{ data, html?, app?, freshness? }` envelope from a script (pre-validation).
 *  `freshness` is the source's own marker for the data it just returned (the
 *  freshness gate); the engine normalizes and caps it. */
export interface RawPayloadEnvelope {
  data: RawSeries[] | RawFunnelSet | RawMatrixSet | RawDatasetBundle;
  html?: string;
  app?: RawAppSpec;
  freshness?: RawFreshness;
}

/** Is this adapter result a `{ data, html?, app? }` envelope (vs a bare
 *  payload)? An object carrying `data`, `html`, OR `app` without a payload
 *  `kind` is one — a bare typed payload always has `kind`, a legacy return is
 *  an array. `app` MUST be checked here too: `{ app }` alone also has no
 *  `kind`, and without this arm it is never recognised as an envelope at all
 *  — the data-is-mandatory reject below can't fire for a shape it never sees
 *  (see sync.ts, which calls this before either reject runs). */
export function isRawPayloadEnvelope(result: unknown): result is RawPayloadEnvelope {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return false;
  const r = result as { kind?: unknown; data?: unknown; html?: unknown; app?: unknown };
  return r.kind === undefined && ('data' in r || 'html' in r || 'app' in r);
}

/** What an adapter may return: time series, one funnel-set, one matrix
 *  payload, one dataset bundle, or a `{ data, html?, app? }` envelope
 *  wrapping one of those. */
export type AdapterResult = RawSeries[] | RawFunnelSet | RawMatrixSet | RawDatasetBundle | RawPayloadEnvelope;

/** Upstream freshness probes get this much wall-clock (below the insight
 *  watchdog); a timeout is a probe failure, which means a full fetch. */
export const FRESHNESS_PROBE_TIMEOUT_MS = 5_000;

/** The adapter contract. Implementations return RAW data; the engine rolls up
 *  series and validates/caps funnel-sets. */
export interface LabAdapter {
  fetch(ctx: AdapterContext): Promise<AdapterResult>;
  /**
   * Optional cheap upstream-freshness check. Resolves the source's RAW
   * freshness answer, or null when the insight declares no probe. Throws (a
   * redacted LabError) on any failure — the engine treats a throw exactly like
   * a changed marker: full fetch.
   */
  probe?(ctx: AdapterContext): Promise<RawFreshness | null>;
}

/** All lab failures throw this so callers can map it (400/404 in routes, exit 1 in CLI). */
export class LabError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LabError';
  }
}
