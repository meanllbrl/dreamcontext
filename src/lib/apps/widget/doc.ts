/**
 * Phone widgets of an App (telefon-widget r2 D1; widget-coklu-gorsel D6-D8). An App declares its
 * widgets in its manifest (`widgets: [{ id, tool, params?, every?, sizes? }]`, or the legacy
 * `widget: { tool, every? }`): each names one of its own READ tools, whose JSON answer is a
 * WidgetDoc. The server never forwards a tool's raw answer: only the output of
 * {@link cutWidgetDoc} reaches the phone (plain text fields cut to fixed lengths, known tones,
 * known block types, at most 4 KB).
 *
 * Every limit lives in {@link WIDGET_LIMITS}: the phone script interpolates it, the dashboard
 * preview imports it. Nothing over a limit is refused any more: it is cut or dropped, and each
 * cut or drop is one warning (field and problem, never the value) for the App's author. Only an
 * answer that is not an object, or has nothing drawable left, is refused.
 */
/** One line, no control or bidi characters (manifest.ts `cleanText`; kept here so the manifest can import this module without a cycle). */
function flatText(v: string): string {
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}
function cleanText(v: string, max: number): string {
  return Array.from(flatText(v)).slice(0, max).join('');
}

export const WIDGET_TONES = ['ok', 'warn', 'bad', 'muted', 'accent', 'accent2'] as const;
export type WidgetTone = (typeof WIDGET_TONES)[number];
export const WIDGET_SIZES = ['small', 'medium', 'large'] as const;
export type WidgetSize = (typeof WIDGET_SIZES)[number];
export const WIDGET_THEMES = ['auto', 'light', 'dark', 'neon'] as const;
export type WidgetTheme = (typeof WIDGET_THEMES)[number];
export const WIDGET_BLOCK_TYPES = ['ring', 'bar', 'dots', 'spark', 'image'] as const;

/** The only place a widget limit is written (D8, C3). */
export const WIDGET_LIMITS = {
  /** The cut doc as JSON, in bytes. */
  docBytes: 4096,
  /** Characters per text field (a longer one is cut to max-1 + "…"). */
  text: {
    title: 24, status: 28, bigValue: 14, bigLabel: 24, bigSub: 24, rowLabel: 22, rowValue: 16,
    blockLabel: 22, blockUnit: 8, dotLabel: 2, alt: 60,
  },
  /** Rows a doc may carry. */
  rows: 6,
  /** Rows the phone draws per size: docs with blocks (D9) and docs without (the v1 layout). */
  rowsPerSize: { small: 2, medium: 3, large: 6 },
  rowsPerSizeText: { small: 2, medium: 6, large: 6 },
  spark: { min: 7, max: 30 },
  dots: { min: 3, max: 14 },
  /** Image blocks the largest size draws (more are dropped before any fetch). */
  images: 1,
  /** The App's image: at most this many MB read, longest side in px, at most this many KB as JPEG. */
  image: { sourceMb: 5, px: 480, kb: 50 },
  accents: 2,
  iconChars: 48,
  urlChars: 200,
  every: { min: 5, max: 360, default: 15 },
} as const;

export const WIDGET_EVERY_DEFAULT = WIDGET_LIMITS.every.default;
export const WIDGET_EVERY_MIN = WIDGET_LIMITS.every.min;
export const WIDGET_EVERY_MAX = WIDGET_LIMITS.every.max;
export const WIDGET_DOC_MAX_BYTES = WIDGET_LIMITS.docBytes;
export const WIDGET_MAX_ROWS = WIDGET_LIMITS.rows;

/** A widget id: what the phone's Parameter names (G1). */
export const WIDGET_ID_RE = /^[a-z][a-z0-9-]{0,23}$/;
export const WIDGET_RESERVED_IDS = ['summary', 'install', 'img'] as const;
/** An image the Mac converted, by the hash of its bytes (G1, G4). */
export const WIDGET_IMG_RE = /^[0-9a-f]{16}\.jpg$/;

export type WidgetParamValue = string | number | boolean;

/** One widget of an App, as the normalised manifest carries it (C1). */
export interface WidgetDecl {
  id: string;
  title: string;
  /** The id of one of the App's own read tools. */
  tool: string;
  /** The tool's inputs, the App author's (D5); sent as the GET query. */
  params?: Record<string, WidgetParamValue>;
  /** Minutes between refreshes, 5-360. */
  every: number;
  sizes: WidgetSize[];
  /** Normalised from the legacy `widget` object (its id is `main`). */
  legacy?: true;
}

export type RingBlock = { type: 'ring' | 'bar'; value: number; max: number; label?: string; unit?: string; tone?: WidgetTone };
export type DotsBlock = { type: 'dots'; items: Array<{ label?: string; on: boolean; tone?: WidgetTone }>; label?: string };
export type SparkBlock = { type: 'spark'; points: number[]; tone?: WidgetTone; label?: string };
/** `url` (the App-relative path the App sent) lives only until the service fetched it; the phone gets `src`. */
export type ImageBlock = { type: 'image'; src?: string; url?: string; alt?: string };
export type WidgetBlock = RingBlock | DotsBlock | SparkBlock | ImageBlock;

export interface WidgetDoc {
  v: 1;
  /** 2 when the doc carries anything past v1 (blocks, icon, theme, accent). */
  schema?: 2;
  title?: string;
  status?: { text: string; tone?: WidgetTone };
  big?: { value: string; label?: string; sub?: string; tone?: WidgetTone };
  rows?: Array<{ label: string; value: string; tone?: WidgetTone }>;
  icon?: string;
  theme?: WidgetTheme;
  accent?: string[];
  blocks?: WidgetBlock[];
  /** big/rows were derived from the blocks for an old script (D7); a v2 script draws the blocks instead. */
  fallback?: true;
}

export interface WidgetWarning { field: string; problem: string }

export type CutResult = { ok: true; doc: WidgetDoc; warnings: WidgetWarning[] } | { ok: false; code: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function tone(v: unknown): WidgetTone | undefined {
  return typeof v === 'string' && (WIDGET_TONES as readonly string[]).includes(v) ? (v as WidgetTone) : undefined;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A short number for a text fallback: whole, or one decimal. */
function fmt(n: number): string {
  return String(Math.round(n * 10) / 10);
}

/** Cut text to `max` characters (max-1 + "…"); the warning says how long it was, never what it said. */
function cutTo(t: string, max: number): { t: string; from: number } | null {
  const chars = Array.from(t);
  if (chars.length <= max) return null;
  return { t: chars.slice(0, max - 1).join('') + '…', from: chars.length };
}

/** An App-relative image path: one leading slash, no "..", no backslash, no scheme, one line. */
function imagePath(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > WIDGET_LIMITS.urlChars) return null;
  if (!/^\/[A-Za-z0-9._~\-/%?=&]*$/.test(v) || v.startsWith('//') || /(^|\/)\.\.?(\/|$|\?)/.test(v)) return null;
  return v;
}

/**
 * Cut a widget tool's answer (already JSON-parsed) to a WidgetDoc. Unknown fields are dropped;
 * text over its length is cut, lists over theirs are shortened, a bad block is dropped, and each
 * of those is a warning naming the field. A doc v1 Apps sent before (every field within its
 * length) comes back byte-identical.
 */
export function cutWidgetDoc(raw: unknown): CutResult {
  if (!isObj(raw)) return { ok: false, code: 'widget_bad_shape:doc' };
  const warnings: WidgetWarning[] = [];
  const warn = (field: string, problem: string): void => { warnings.push({ field, problem }); };
  /** A number or a string as one line within `max` (cut with a warning); a wrong kind is dropped with one. */
  const text = (v: unknown, max: number, f: string): string | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
    if (typeof v !== 'string') { warn(f, 'not text'); return undefined; }
    const t = flatText(v);
    if (!t) return undefined;
    const c = cutTo(t, max);
    if (c) { warn(f, `cut ${c.from} → ${max}`); return c.t; }
    return t;
  };
  const L = WIDGET_LIMITS.text;
  const doc: WidgetDoc = { v: 1 };

  const title = text(raw.title, L.title, 'title');
  if (title) doc.title = title;
  if (raw.status !== undefined && raw.status !== null) {
    if (!isObj(raw.status)) warn('status', 'not an object');
    else {
      const t = text(raw.status.text, L.status, 'status.text');
      if (t) doc.status = { text: t, ...(tone(raw.status.tone) ? { tone: tone(raw.status.tone) } : {}) };
    }
  }
  if (raw.big !== undefined && raw.big !== null) {
    if (!isObj(raw.big)) warn('big', 'not an object');
    else {
      const value = text(raw.big.value, L.bigValue, 'big.value');
      const label = text(raw.big.label, L.bigLabel, 'big.label');
      const sub = text(raw.big.sub, L.bigSub, 'big.sub');
      if (value) doc.big = { value, ...(label ? { label } : {}), ...(sub ? { sub } : {}), ...(tone(raw.big.tone) ? { tone: tone(raw.big.tone) } : {}) };
    }
  }
  if (raw.rows !== undefined && raw.rows !== null) {
    if (!Array.isArray(raw.rows)) warn('rows', 'not a list');
    else {
      if (raw.rows.length > WIDGET_LIMITS.rows) warn('rows', `${raw.rows.length} → ${WIDGET_LIMITS.rows}`);
      const rows: NonNullable<WidgetDoc['rows']> = [];
      for (let i = 0; i < Math.min(raw.rows.length, WIDGET_LIMITS.rows); i++) {
        const r = raw.rows[i];
        if (!isObj(r)) { warn(`rows[${i}]`, 'not an object'); continue; }
        const label = text(r.label, L.rowLabel, `rows[${i}].label`);
        const value = text(r.value, L.rowValue, `rows[${i}].value`);
        if (!label && !value) continue;
        rows.push({ label: label ?? '', value: value ?? '', ...(tone(r.tone) ? { tone: tone(r.tone) } : {}) });
      }
      if (rows.length) doc.rows = rows;
    }
  }

  // ─── schema 2: icon, theme, accent, blocks ───
  if (raw.icon !== undefined && raw.icon !== null) {
    if (typeof raw.icon === 'string' && /^[a-z0-9.]+$/.test(raw.icon) && raw.icon.length <= WIDGET_LIMITS.iconChars) doc.icon = raw.icon;
    else warn('icon', 'not an SF Symbol name');
  }
  if (raw.theme !== undefined && raw.theme !== null) {
    if (typeof raw.theme === 'string' && (WIDGET_THEMES as readonly string[]).includes(raw.theme)) doc.theme = raw.theme as WidgetTheme;
    else warn('theme', 'unknown theme');
  }
  if (raw.accent !== undefined && raw.accent !== null) {
    const list = Array.isArray(raw.accent) ? raw.accent : [raw.accent];
    const ok = list.slice(0, WIDGET_LIMITS.accents).filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)).map((c) => c.toLowerCase());
    if (ok.length !== list.length) warn('accent', 'not one or two #rrggbb colours');
    if (ok.length) doc.accent = ok;
  }
  if (raw.blocks !== undefined && raw.blocks !== null) {
    if (!Array.isArray(raw.blocks)) warn('blocks', 'not a list');
    else {
      const blocks: WidgetBlock[] = [];
      let images = 0;
      raw.blocks.forEach((b, i) => {
        const f = `blocks[${i}]`;
        if (!isObj(b)) { warn(f, 'not an object'); return; }
        const label = text(b.label, L.blockLabel, `${f}.label`);
        const t = tone(b.tone);
        if (b.tone !== undefined && !t) warn(`${f}.tone`, 'unknown tone');
        switch (b.type) {
          case 'ring': case 'bar': {
            const value = num(b.value);
            const max = num(b.max);
            if (value === null || max === null || max <= 0) { warn(f, 'needs a number value and a max above 0'); return; }
            const unit = text(b.unit, L.blockUnit, `${f}.unit`);
            blocks.push({ type: b.type, value, max, ...(label ? { label } : {}), ...(unit ? { unit } : {}), ...(t ? { tone: t } : {}) });
            return;
          }
          case 'dots': {
            if (!Array.isArray(b.items)) { warn(f, 'needs items'); return; }
            const items: DotsBlock['items'] = [];
            for (const [j, it] of b.items.entries()) {
              if (!isObj(it) || typeof it.on !== 'boolean') { warn(`${f}.items[${j}]`, 'needs on: true or false'); continue; }
              const l = text(it.label, L.dotLabel, `${f}.items[${j}].label`);
              const it2 = tone(it.tone);
              items.push({ ...(l ? { label: l } : {}), on: it.on, ...(it2 ? { tone: it2 } : {}) });
            }
            if (items.length < WIDGET_LIMITS.dots.min) { warn(f, `dots: ${items.length} items, fewer than ${WIDGET_LIMITS.dots.min}`); return; }
            if (items.length > WIDGET_LIMITS.dots.max) warn(`${f}.items`, `${items.length} → ${WIDGET_LIMITS.dots.max}`);
            blocks.push({ type: 'dots', items: items.slice(-WIDGET_LIMITS.dots.max), ...(label ? { label } : {}) });
            return;
          }
          case 'spark': {
            const pts = Array.isArray(b.points) ? b.points.map(num) : [];
            const clean = pts.filter((p): p is number => p !== null);
            if (Array.isArray(b.points) && clean.length !== b.points.length) warn(`${f}.points`, 'not all numbers');
            if (clean.length < WIDGET_LIMITS.spark.min) { warn(f, `spark: ${clean.length} points, fewer than ${WIDGET_LIMITS.spark.min}`); return; }
            if (clean.length > WIDGET_LIMITS.spark.max) warn(`${f}.points`, `${clean.length} → ${WIDGET_LIMITS.spark.max}`);
            blocks.push({ type: 'spark', points: clean.slice(-WIDGET_LIMITS.spark.max), ...(t ? { tone: t } : {}), ...(label ? { label } : {}) });
            return;
          }
          case 'image': {
            const url = imagePath(b.url);
            if (!url) { warn(`${f}.url`, 'not a path of this App'); return; }
            if (images >= WIDGET_LIMITS.images) { warn(f, 'one image per widget; dropped'); return; }
            images++;
            const alt = text(b.alt, L.alt, `${f}.alt`);
            blocks.push({ type: 'image', url, ...(alt ? { alt } : {}) });
            return;
          }
          default:
            warn(f, 'unknown block type');
        }
      });
      if (blocks.length) doc.blocks = blocks;
    }
  }
  return finish(doc, warnings);
}

/**
 * The text fallback (D7) and the byte budget (D8): over 4 KB drops blocks from the end, then rows
 * from the end; nothing drawable left is the only refusal. Also used after the service turned an
 * image `url` into its `src` (or dropped it).
 */
export function finish(doc: WidgetDoc, warnings: WidgetWarning[]): CutResult {
  const authored = { big: doc.big, status: doc.status, rows: doc.rows };
  const derive = !doc.fallback && !authored.big && !authored.status && !authored.rows;
  const build = (): WidgetDoc => {
    const out: WidgetDoc = { ...doc };
    delete out.fallback;
    if (derive || doc.fallback) {
      delete out.big; delete out.rows;
      const fb = fallbackText(out.blocks ?? []);
      if (fb.big) out.big = fb.big;
      if (fb.rows.length) out.rows = fb.rows;
      if (fb.big || fb.rows.length) out.fallback = true;
    }
    if (!out.blocks?.length) delete out.blocks;
    const v2 = !!(out.blocks || out.icon || out.theme || out.accent);
    delete out.schema;
    // Key order: v, schema, then v1's order (title, status, big, rows), then the rest.
    return v2 ? reorder({ ...out, schema: 2 }) : out;
  };
  let out = build();
  const size = (): number => Buffer.byteLength(JSON.stringify(out), 'utf-8');
  while (size() > WIDGET_LIMITS.docBytes) {
    if (doc.blocks?.length) {
      warnings.push({ field: `blocks[${doc.blocks.length - 1}]`, problem: 'over 4 KB; dropped' });
      doc = { ...doc, blocks: doc.blocks.slice(0, -1) };
    } else if (doc.rows?.length && !doc.fallback) {
      warnings.push({ field: `rows[${doc.rows.length - 1}]`, problem: 'over 4 KB; dropped' });
      const rest = doc.rows.slice(0, -1);
      doc = { ...doc, rows: rest };
      if (!rest.length) delete doc.rows;
    } else return { ok: false, code: 'widget_bad_shape:size' };
    out = build();
  }
  if (!out.big && !out.status && !out.rows && !out.blocks?.some((b) => b.type !== 'image' || !!b.src || !!b.url)) return { ok: false, code: 'widget_bad_shape:empty' };
  return { ok: true, doc: out, warnings };
}

function reorder(d: WidgetDoc): WidgetDoc {
  const keys: Array<keyof WidgetDoc> = ['v', 'schema', 'title', 'status', 'big', 'rows', 'icon', 'theme', 'accent', 'blocks', 'fallback'];
  const out: Record<string, unknown> = {};
  for (const k of keys) if (d[k] !== undefined) out[k] = d[k];
  return out as unknown as WidgetDoc;
}

/** What a v1 script draws when the App sent blocks only (D7). */
function fallbackText(blocks: readonly WidgetBlock[]): { big?: WidgetDoc['big']; rows: NonNullable<WidgetDoc['rows']> } {
  const L = WIDGET_LIMITS.text;
  const cut = (t: string, max: number): string => cutTo(t, max)?.t ?? t;
  let big: WidgetDoc['big'];
  const rows: NonNullable<WidgetDoc['rows']> = [];
  for (const b of blocks) {
    if (b.type === 'ring' || b.type === 'bar') {
      if (!big) { big = { value: cut(`${fmt(b.value)} / ${fmt(b.max)}`, L.bigValue), ...(b.label ? { label: b.label } : {}), ...(b.tone ? { tone: b.tone } : {}) }; continue; }
      rows.push({ label: cut(b.label ?? '', L.rowLabel), value: cut(`${fmt(b.value)}/${fmt(b.max)}${b.unit ? ` ${b.unit}` : ''}`, L.rowValue), ...(b.tone ? { tone: b.tone } : {}) });
    } else if (b.type === 'dots') {
      rows.push({ label: cut(b.label ?? 'Seri', L.rowLabel), value: `${b.items.filter((i) => i.on).length}/${b.items.length}` });
    } else if (b.type === 'spark') {
      rows.push({ label: cut(b.label ?? 'Son', L.rowLabel), value: cut(fmt(b.points[b.points.length - 1]), L.rowValue), ...(b.tone ? { tone: b.tone } : {}) });
    }
  }
  return { ...(big ? { big } : {}), rows: rows.slice(0, WIDGET_LIMITS.rows) };
}

/** One line of at most 80 characters for an error the phone shows (never a stack or a path). */
export function widgetErrorText(v: string): string {
  return cleanText(v, 80);
}
