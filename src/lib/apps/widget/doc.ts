/**
 * Phone widgets of an App (telefon-widget r2, D1). An App declares `widget: { tool, every? }` in
 * its manifest: `tool` names one of its own READ tools, whose JSON answer is a WidgetDoc v1. The
 * server never forwards a tool's raw answer: only the output of {@link cutWidgetDoc} reaches the
 * phone (plain text fields, fixed lengths, five tones, at most 6 rows, at most 4 KB).
 */
/** One line, no control or bidi characters, at most `max` characters (manifest.ts `cleanText`;
 *  kept here so the manifest can import this module without a cycle). */
function cleanText(v: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(flat).slice(0, max).join('');
}

export const WIDGET_TONES = ['ok', 'warn', 'bad', 'muted', 'accent'] as const;
export type WidgetTone = (typeof WIDGET_TONES)[number];

export const WIDGET_EVERY_DEFAULT = 15;
export const WIDGET_EVERY_MIN = 5;
export const WIDGET_EVERY_MAX = 360;
export const WIDGET_DOC_MAX_BYTES = 4096;
export const WIDGET_MAX_ROWS = 6;

export interface WidgetDecl {
  /** The id of one of the App's own read tools. */
  tool: string;
  /** Minutes between refreshes, 5-360. */
  every: number;
}

export interface WidgetDoc {
  v: 1;
  title?: string;
  status?: { text: string; tone?: WidgetTone };
  big?: { value: string; label?: string; sub?: string; tone?: WidgetTone };
  rows?: Array<{ label: string; value: string; tone?: WidgetTone }>;
}

export type CutResult = { ok: true; doc: WidgetDoc } | { ok: false; code: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A number or a string, cleaned to one line of at most `max` characters; anything else is absent. */
function text(v: unknown, max: number): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') return undefined;
  const t = cleanText(v, max + 1);
  return t ? t : undefined;
}

function tone(v: unknown): WidgetTone | undefined {
  return typeof v === 'string' && (WIDGET_TONES as readonly string[]).includes(v) ? (v as WidgetTone) : undefined;
}

/**
 * Cut a widget tool's answer (already JSON-parsed) to a WidgetDoc v1. Unknown fields are dropped;
 * a field over its length is an error naming it (`widget_bad_shape:<field>`), so the App's author
 * sees what to shorten instead of a silently cut number.
 */
export function cutWidgetDoc(raw: unknown): CutResult {
  if (!isObj(raw)) return { ok: false, code: 'widget_bad_shape:doc' };
  const bad = (f: string): CutResult => ({ ok: false, code: `widget_bad_shape:${f}` });
  const doc: WidgetDoc = { v: 1 };
  // undefined = absent, null = present but wrong (a non-text value, or over its length).
  const field = (v: unknown, max: number): string | undefined | null => {
    if (v === undefined || v === null) return undefined;
    const t = text(v, max);
    if (t === undefined) return typeof v === 'string' ? undefined : null;
    return Array.from(t).length > max ? null : t;
  };
  if (raw.title !== undefined) {
    const t = field(raw.title, 24);
    if (t === null) return bad('title');
    if (t) doc.title = t;
  }
  if (raw.status !== undefined && raw.status !== null) {
    if (!isObj(raw.status)) return bad('status');
    const t = field(raw.status.text, 28);
    if (t === null) return bad('status.text');
    if (t) doc.status = { text: t, ...(tone(raw.status.tone) ? { tone: tone(raw.status.tone) } : {}) };
  }
  if (raw.big !== undefined && raw.big !== null) {
    if (!isObj(raw.big)) return bad('big');
    const value = field(raw.big.value, 14);
    const label = field(raw.big.label, 24);
    const sub = field(raw.big.sub, 24);
    if (value === null) return bad('big.value');
    if (label === null) return bad('big.label');
    if (sub === null) return bad('big.sub');
    if (value) doc.big = { value, ...(label ? { label } : {}), ...(sub ? { sub } : {}), ...(tone(raw.big.tone) ? { tone: tone(raw.big.tone) } : {}) };
  }
  if (raw.rows !== undefined && raw.rows !== null) {
    if (!Array.isArray(raw.rows)) return bad('rows');
    if (raw.rows.length > WIDGET_MAX_ROWS) return bad('rows');
    const rows: NonNullable<WidgetDoc['rows']> = [];
    for (let i = 0; i < raw.rows.length; i++) {
      const r = raw.rows[i];
      if (!isObj(r)) return bad(`rows[${i}]`);
      const label = field(r.label, 22);
      const value = field(r.value, 16);
      if (label === null) return bad(`rows[${i}].label`);
      if (value === null) return bad(`rows[${i}].value`);
      if (!label && !value) continue;
      rows.push({ label: label ?? '', value: value ?? '', ...(tone(r.tone) ? { tone: tone(r.tone) } : {}) });
    }
    if (rows.length) doc.rows = rows;
  }
  if (!doc.big && !doc.status && !doc.rows) return bad('empty');
  if (Buffer.byteLength(JSON.stringify(doc), 'utf-8') > WIDGET_DOC_MAX_BYTES) return bad('size');
  return { ok: true, doc };
}

/** One line of at most 80 characters for an error the phone shows (never a stack or a path). */
export function widgetErrorText(v: string): string {
  return cleanText(v, 80);
}
