/**
 * The Scriptable script a phone pastes for one App's widgets (telefon-widget r2 D6;
 * widget-coklu-gorsel D1, D9-D12, D14). One script per App: each home-screen widget's Parameter
 * names the widget to draw (`kilo`); an empty Parameter draws the App's first widget, so a phone
 * set up for a single widget needs none. It asks the Mac with its bearer key (10 s), keeps the
 * last good answer of each widget in Scriptable's own on-phone storage (`FileManager.local()`,
 * never iCloud) and draws it; when the Mac does not answer it draws that cached copy with its age
 * (orange past 2x the refresh time), never an error screen. Data is drawn, never evaluated; only
 * Scriptable APIs are used (DrawContext for rings and lines, stacks for bars and dots).
 *
 * A doc without blocks (every App written before) is drawn exactly as the v1 script drew it.
 * Block types a later Mac sends that this script does not know are skipped, so new blocks need no
 * reinstall; the script never updates itself (D14).
 */
import { WIDGET_ID_RE, WIDGET_LIMITS } from './doc.js';
import { AGENT_TINT_HEX, FIGURE_DRAW, FIGURE_FRAME, FIGURE_TONE_HEX } from '../../agents/figure-draw.js';

/** The agent figures and tones the Threads faces draw (static, ours: no answer data reaches it). */
const FIG_JSON = JSON.stringify({ draw: FIGURE_DRAW, frame: FIGURE_FRAME, tones: FIGURE_TONE_HEX, tints: AGENT_TINT_HEX });

export interface PhoneScriptInput {
  /** `https://<host>`: the App's permanent host (fixed) or the quick tunnel. */
  origin: string;
  /** The App's permanent host (`/__widget/<id>.json`) or the quick address (`/w/<appKey>/<id>.json`). */
  fixed: boolean;
  /** The phone key (base64url). */
  key: string;
  /** Minutes between refreshes when a summary carries none. */
  every: number;
  /** The App's display name (the title when its doc has none). */
  name: string;
  /** The App key, for the addresses and the cache files' names ([0-9a-f]). */
  appKey: string;
  /**
   * The widget an empty Parameter draws: the one the owner pressed "Put on iPhone Home Screen" on.
   * Absent: the summary address, which answers the first widget that is on.
   */
  first?: string;
  /**
   * The phone app's fixed address (`https://<host>`): a tap on the widget opens dreamcontext there,
   * at this widget (`#widgets/w/<appKey>/<id>`), never Scriptable (owner 2026-12-12). Absent (no
   * fixed address): the widget sets no link of its own.
   */
  tap?: string | null;
}

/** The script's version: the install page records it (D14). 3 = the copy sets its own tap link
 *  (`tap`, owner 2026-12-12); an older copy opens Scriptable on a tap and must be added again. */
export const PHONE_SCRIPT_VERSION = 3 as const;

/** A tap origin the script takes (else the copy sets no link of its own). */
const tapTaken = (tap: string | null | undefined): tap is string => typeof tap === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(tap);

/**
 * The version an install records for the script it handed out: 3 only when that script really got
 * the tap link. A copy made on a temporary address has none, so it records 2 and the board tells
 * the owner to add it again once the fixed address is back (review r2).
 */
export const scriptVersionFor = (tap: string | null | undefined): 2 | 3 => (tapTaken(tap) ? PHONE_SCRIPT_VERSION : 2);

/** The script's name in Scriptable, as the install page tells the owner to save it. */
export function phoneScriptName(name: string): string {
  return `DC ${name}`.replace(/[/\\:]/g, ' ').slice(0, 60);
}

/** The whole script text. Every value goes in as one JSON literal, so nothing in a name or a URL can break out of it. */
export function phoneScript(i: PhoneScriptInput): string {
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(i.origin)) throw new Error('bad widget url');
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(i.key)) throw new Error('bad widget key');
  if (!/^[0-9a-f]{16}$/.test(i.appKey)) throw new Error('bad app key');
  if (i.first !== undefined && !WIDGET_ID_RE.test(i.first)) throw new Error('bad widget id');
  const tap = tapTaken(i.tap) ?`${i.tap}/#widgets/w/${i.appKey}/` : '';
  const base = i.fixed ? `${i.origin}/__widget/` : `${i.origin}/w/${i.appKey}/`;
  const url0 = i.first ? `${base}${i.first}.json` : i.fixed ? `${i.origin}/__widget/summary.json` : `${i.origin}/w/${i.appKey}.json`;
  const lim = { rows: WIDGET_LIMITS.rowsPerSize, rowsText: WIDGET_LIMITS.rowsPerSizeText, sparkMin: WIDGET_LIMITS.spark.min };
  // `origin` is a plain string: Scriptable has no URL global, and the insight widget's links are built from it (D12).
  const cfg = JSON.stringify({ origin: i.origin, base, url0, key: i.key, every: i.every, name: i.name, appKey: i.appKey, first: i.first ?? '', tap, lim })
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  // The comment line takes letters, digits, spaces and . _ - only (a line separator would end it).
  return `// dreamcontext widget: ${phoneScriptName(i.name).replace(/[^\p{L}\p{N} ._-]/gu, '')}
// Made by dreamcontext on your Mac. It reads this App's widgets from your Mac and nothing else.
// Each home-screen widget: Edit Widget, Parameter = the widget's name (empty = the first one).
const CFG = ${cfg};
const FIG = ${FIG_JSON};
${PHONE_BODY}`;
}

/** The fixed part (tested under a Scriptable shim, tests/unit/apps-widget-phone.test.ts). */
const PHONE_BODY = String.raw`const TONE = { ok: '#1a7f4b', warn: '#c27400', bad: '#c62828', muted: '#8a8a8e', accent: '#6d4aff', accent2: '#0a84ff' };
const THEMES = {
  light: { bg: '#ffffff', fg: '#111111', ok: '#1a7f4b', warn: '#c27400', bad: '#c62828', accent: '#6d4aff', accent2: '#0a84ff', muted: '#8a8a8e' },
  dark: { bg: '#1c1c1e', fg: '#f2f2f7', ok: '#34c759', warn: '#ff9f0a', bad: '#ff453a', accent: '#9d85ff', accent2: '#64d2ff', muted: '#98989d' },
  neon: { bg: '#0b0b16', bg2: '#1a0b2e', fg: '#f5f3ff', ok: '#3dffa2', warn: '#ffd60a', bad: '#ff4d6d', accent: '#c86bff', accent2: '#3de1ff', muted: '#9a95b8' }
};
const SIZE_TR = { small: 'küçük', medium: 'orta', large: 'büyük' };
const ID_RE = /^[a-z][a-z0-9-]{0,23}$/;
const IMG_RE = /^[0-9a-f]{16}\.jpg$/;
const fm = FileManager.local();
const PARAM = String((typeof args !== 'undefined' && args && args.widgetParameter) || '').trim();
// G1: the Parameter only picks a widget id; anything else makes no request and names no file.
const BAD_PARAM = PARAM !== '' && !ID_RE.test(PARAM);
const URL0 = PARAM && !BAD_PARAM ? CFG.base + PARAM + '.json' : CFG.url0;
// The kept copy is per widget: an empty Parameter draws CFG.first when the page named one.
const WID = PARAM && !BAD_PARAM ? PARAM : (CFG.first || '');
const cachePath = fm.joinPath(fm.documentsDirectory(), WID ? 'dc-widget-' + CFG.appKey + '-' + WID + '.json' : 'dc-widget-' + CFG.appKey + '.json');

function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'şimdi';
  if (m < 60) return m + ' dk önce';
  const h = Math.round(m / 60);
  if (h < 48) return h + ' sa önce';
  return Math.round(h / 24) + ' gün önce';
}

async function load() {
  try {
    const r = new Request(URL0);
    r.method = 'GET';
    r.headers = { Authorization: 'Bearer ' + CFG.key, Accept: 'application/json' };
    r.timeoutInterval = 10;
    const j = await r.loadJSON();
    const code = r.response ? r.response.statusCode : 0;
    if (code === 200 && j && j.v === 1) {
      // Only an answer with a summary replaces the kept copy: a "not read yet" or a failed read
      // is drawn over the last good one, never instead of it.
      if (j.doc || j.threads) {
        fm.writeString(cachePath, JSON.stringify(j));
        return { snap: j, live: true, code: code };
      }
      const kept = readCache();
      if (kept && (kept.doc || kept.threads)) return { snap: kept, live: true, code: code, error: j.error || null };
      return { snap: j, live: true, code: code, error: j.error || null };
    }
    return { snap: readCache(), live: false, code: code };
  } catch (e) {
    return { snap: readCache(), live: false, code: 0 };
  }
}

function readCache() {
  try { return fm.fileExists(cachePath) ? JSON.parse(fm.readString(cachePath)) : null; } catch (e) { return null; }
}

/** An image of the summary, cached on the phone by its name (the hash of its bytes). */
async function loadImg(src) {
  const p = fm.joinPath(fm.documentsDirectory(), 'dc-widget-img-' + src);
  try { if (fm.fileExists(p)) { const kept = fm.readImage(p); if (kept) return kept; } } catch (e) { /* fetch again */ }
  try {
    const r = new Request(CFG.base + 'img/' + src);
    r.method = 'GET';
    r.headers = { Authorization: 'Bearer ' + CFG.key };
    r.timeoutInterval = 10;
    const img = await r.loadImage();
    if (!r.response || r.response.statusCode !== 200 || !img) return null;
    try { fm.writeImage(p, img); } catch (e) { /* drawn once without a copy */ }
    return img;
  } catch (e) {
    return null;
  }
}

const dark = (function () { try { return typeof Device !== 'undefined' && Device.isUsingDarkAppearance(); } catch (e) { return false; } })();

/** The palette of a doc (D12): no theme = the v1 colours exactly; auto follows the phone. */
function pal(doc) {
  const theme = doc && doc.theme;
  const acc = doc && Array.isArray(doc.accent) ? doc.accent : [];
  const over = function (t) { return t === 'accent' && acc[0] ? acc[0] : t === 'accent2' && acc[1] ? acc[1] : null; };
  if (theme === 'light' || theme === 'dark' || theme === 'neon') {
    const T = THEMES[theme];
    const hex = function (t) { return over(t) || T[t] || T.muted; };
    return {
      hex: hex, c: function (t, fb) { return new Color(T[t] || over(t) ? hex(t) : (fb || T.muted)); },
      fg: new Color(T.fg), track: theme === 'light' ? 0.18 : 0.22,
      paint: function (w) {
        if (theme === 'neon') { const g = new LinearGradient(); g.colors = [new Color(T.bg), new Color(T.bg2)]; g.locations = [0, 1]; w.backgroundGradient = g; }
        else w.backgroundColor = new Color(T.bg);
      }
    };
  }
  if (theme === 'auto') {
    const L = THEMES.light, D = THEMES.dark;
    const hl = function (t) { return over(t) || L[t] || L.muted; };
    const hd = function (t) { return over(t) || D[t] || D.muted; };
    return {
      hex: function (t) { return dark ? hd(t) : hl(t); },
      c: function (t) { return Color.dynamic(new Color(hl(t)), new Color(hd(t))); },
      fg: Color.dynamic(new Color(L.fg), new Color(D.fg)), track: dark ? 0.22 : 0.18,
      paint: function (w) { w.backgroundColor = Color.dynamic(new Color(L.bg), new Color(D.bg)); }
    };
  }
  const hex = function (t) { return over(t) || TONE[t] || TONE.muted; };
  return {
    hex: hex, c: function (t, fb) { return new Color(over(t) || TONE[t] || fb || TONE.muted); },
    fg: Color.dynamic(new Color('#111111'), new Color('#f2f2f7')), track: dark ? 0.22 : 0.18,
    paint: function (w) { w.backgroundColor = Color.dynamic(new Color('#ffffff'), new Color('#1c1c1e')); }
  };
}

function everyOf(snap) {
  const e = snap && typeof snap.every === 'number' ? snap.every : 0;
  return e >= 5 && e <= 360 ? e : CFG.every;
}

/** The last line: the age, or why the copy is old. */
function footer(w, res, P, every) {
  const snap = res.snap;
  const doc = snap && snap.doc ? snap.doc : null;
  const at = snap.fetchedAt ? Date.parse(snap.fetchedAt) : NaN;
  const age = isNaN(at) ? null : Math.max(0, Date.now() - at);
  const off = res.code === 404;
  const late = !res.live && !off && (age === null || age > 2 * every * 60000);
  const problem = res.live && res.error && doc ? String(res.error.text || 'Okunamadı') : null;
  const when = age === null ? '' : ago(age);
  const text = off ? "Mac'te kapalı" + (when ? ' · son ' + when : '')
    : late ? "Mac'e ulaşılamıyor" + (when ? ' · son ' + when : '')
    : problem ? problem + (when ? ' · son ' + when : '')
    : when;
  if (text) {
    const foot = w.addText(text);
    foot.font = Font.systemFont(10); foot.textColor = late || off || problem ? P.c('warn') : P.c('muted'); foot.lineLimit = 1;
  }
}

/** A doc with no blocks: the v1 layout, line for line (D9), in the doc's palette. */
function drawText(res, family, P) {
  const color = P.c;
  const every = everyOf(res.snap);
  const w = new ListWidget();
  P.paint(w);
  const fg = P.fg;
  w.setPadding(12, 14, 12, 14);
  const snap = res.snap;
  const doc = snap && snap.doc ? snap.doc : null;
  const title = String((doc && doc.title) || (snap && snap.app && snap.app.name) || CFG.name);
  if (doc && doc.icon) headerRow(w, doc, title, P, false);
  else { const head = w.addText(title); head.font = Font.semiboldSystemFont(13); head.textColor = color('muted'); head.lineLimit = 1; }
  w.addSpacer(4);
  if (!snap) {
    const t = w.addText(res.code === 404 ? "Bu widget Mac'te kapalı" : "Mac'e ulaşılamadı");
    t.font = Font.mediumSystemFont(14); t.textColor = fg;
    w.addSpacer();
    const f = w.addText(res.code === 404 ? "Mac'te App kartından yeniden aç" : 'dreamcontext açık mı?');
    f.font = Font.systemFont(11); f.textColor = color('muted');
    w.refreshAfterDate = new Date(Date.now() + every * 60000);
    return w;
  }
  const small = family === 'small';
  if (doc && doc.big) {
    const b = w.addText(String(doc.big.value)); b.font = Font.boldSystemFont(small ? 26 : 30); b.textColor = doc.big.tone ? color(doc.big.tone) : fg; b.minimumScaleFactor = 0.5; b.lineLimit = 1;
    const sub = [doc.big.label, doc.big.sub].filter(Boolean).join(' · ');
    if (sub) { const s = w.addText(sub); s.font = Font.systemFont(11); s.textColor = color('muted'); s.lineLimit = 1; }
  }
  if (doc && doc.status && !(small && doc.big && doc.rows && doc.rows.length)) {
    const s = w.addText(String(doc.status.text)); s.font = Font.mediumSystemFont(13); s.textColor = color(doc.status.tone, TONE.muted); s.lineLimit = 1;
  }
  if (!doc && snap.error) {
    const e = w.addText(String(snap.error.text || 'Okunamadı')); e.font = Font.mediumSystemFont(13); e.textColor = color('warn'); e.lineLimit = 2;
  }
  const rows = (doc && doc.rows) || [];
  if (rows.length) w.addSpacer(4);
  for (const r of rows.slice(0, CFG.lim.rowsText[family] || 6)) {
    const st = w.addStack(); st.centerAlignContent();
    const l = st.addText(String(r.label)); l.font = Font.systemFont(12); l.textColor = color('muted'); l.lineLimit = 1;
    st.addSpacer();
    const v = st.addText(String(r.value)); v.font = Font.semiboldSystemFont(12); v.textColor = r.tone ? color(r.tone) : fg; v.lineLimit = 1;
  }
  w.addSpacer();
  // No age without a time (a summary not read yet): the line says what is happening instead.
  footer(w, res, P, every);
  w.refreshAfterDate = new Date(Date.now() + every * 60000);
  return w;
}

/** A short message in place of the widget (a bad Parameter, a size the widget is not for). */
function drawNote(P, title, line, sub) {
  const w = new ListWidget();
  P.paint(w);
  w.setPadding(12, 14, 12, 14);
  const head = w.addText(String(title)); head.font = Font.semiboldSystemFont(13); head.textColor = P.c('muted'); head.lineLimit = 1;
  w.addSpacer(4);
  const t = w.addText(line); t.font = Font.mediumSystemFont(14); t.textColor = P.fg; t.lineLimit = 2;
  w.addSpacer();
  if (sub) { const f = w.addText(sub); f.font = Font.systemFont(11); f.textColor = P.c('muted'); f.lineLimit = 2; }
  w.refreshAfterDate = new Date(Date.now() + CFG.every * 60000);
  return w;
}

// ─── Blocks (D10, D11) ───

function n1(v) { const r = Math.round(Number(v) * 10) / 10; return isFinite(r) ? String(r) : ''; }
function frac(b) { const f = Number(b.value) / Number(b.max); return isFinite(f) ? Math.max(0, Math.min(1, f)) : 0; }

function headerRow(w, doc, title, P, chip) {
  const h = w.addStack(); h.layoutHorizontally(); h.centerAlignContent();
  if (doc.icon) {
    let sym = null;
    try { sym = SFSymbol.named(String(doc.icon)); } catch (e) { sym = null; }
    if (sym && sym.image) { const im = h.addImage(sym.image); im.imageSize = new Size(13, 13); im.tintColor = P.c('accent'); h.addSpacer(5); }
  }
  const t = h.addText(title); t.font = Font.semiboldSystemFont(13); t.textColor = P.c('muted'); t.lineLimit = 1;
  h.addSpacer();
  if (chip && doc.status) {
    const tone = doc.status.tone || 'muted';
    const c = h.addStack(); c.setPadding(2, 8, 2, 8); c.cornerRadius = 8; c.backgroundColor = new Color(P.hex(tone), 0.18);
    const ct = c.addText(String(doc.status.text)); ct.font = Font.semiboldSystemFont(11); ct.textColor = P.c(tone); ct.lineLimit = 1;
  }
}

function arc(dc, size, lw, to, color) {
  const r = (size - lw) / 2, c = size / 2;
  const a0 = -90, a1 = -90 + to * 360;
  const n = Math.max(1, Math.ceil((a1 - a0) / 2));
  const p = new Path();
  const at = function (a) { const rad = a * Math.PI / 180; return new Point(c + r * Math.cos(rad), c + r * Math.sin(rad)); };
  for (let i = 0; i <= n; i++) { const pt = at(a0 + (a1 - a0) * i / n); if (i === 0) p.move(pt); else p.addLine(pt); }
  dc.addPath(p); dc.setStrokeColor(color); dc.setLineWidth(lw); dc.strokePath();
  if (to < 1) {
    // Round ends: a dot at each end of the arc.
    dc.setFillColor(color);
    for (const a of [a0, a1]) { const pt = at(a); dc.fillEllipse(new Rect(pt.x - lw / 2, pt.y - lw / 2, lw, lw)); }
  }
}

function centered(st, text, font, color) {
  const row = st.addStack(); row.layoutHorizontally(); row.addSpacer();
  const t = row.addText(text); t.font = font; t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = 0.6;
  row.addSpacer();
}

function ringEl(parent, b, size, lw, P, pct) {
  const hex = P.hex(b.tone || 'accent');
  const dc = new DrawContext(); dc.size = new Size(size, size); dc.opaque = false; dc.respectScreenScale = true;
  arc(dc, size, lw, 1, new Color(hex, P.track));
  const f = frac(b);
  if (f > 0) arc(dc, size, lw, f, new Color(hex));
  const st = parent.addStack(); st.size = new Size(size, size); st.backgroundImage = dc.getImage(); st.layoutVertically();
  st.addSpacer();
  if (pct) centered(st, Math.round(f * 100) + '%', Font.boldRoundedSystemFont(size > 80 ? 22 : 17), P.fg);
  else {
    centered(st, n1(b.value), Font.boldRoundedSystemFont(size > 100 ? 26 : 20), P.fg);
    centered(st, '/ ' + n1(b.max) + (b.unit ? ' ' + b.unit : ''), Font.systemFont(size > 100 ? 11 : 9), P.c('muted'));
  }
  st.addSpacer();
}

function barEl(parent, b, width, P) {
  const top = parent.addStack(); top.layoutHorizontally(); top.size = new Size(width, 0);
  const l = top.addText(String(b.label || '')); l.font = Font.systemFont(11); l.textColor = P.c('muted'); l.lineLimit = 1;
  top.addSpacer();
  const v = top.addText(n1(b.value)); v.font = Font.semiboldSystemFont(11); v.textColor = P.fg;
  const m = top.addText('/' + n1(b.max) + (b.unit ? ' ' + b.unit : '')); m.font = Font.systemFont(11); m.textColor = P.c('muted');
  parent.addSpacer(3);
  const hex = P.hex(b.tone || 'accent');
  const track = parent.addStack(); track.layoutHorizontally(); track.size = new Size(width, 6); track.cornerRadius = 3; track.backgroundColor = new Color(hex, P.track);
  const fill = track.addStack(); fill.size = new Size(Math.max(6, Math.round(width * frac(b))), 6); fill.cornerRadius = 3; fill.backgroundColor = new Color(hex);
  track.addSpacer();
}

function dotsEl(parent, b, d, P, labels) {
  const st = parent.addStack(); st.layoutHorizontally(); st.spacing = Math.round(d * 0.45);
  for (const it of b.items || []) {
    const col = st.addStack(); col.layoutVertically(); col.spacing = 2;
    const dot = col.addStack(); dot.size = new Size(d, d); dot.cornerRadius = d / 2;
    if (it.on) dot.backgroundColor = new Color(P.hex(it.tone || 'accent'));
    else if (it.tone) { dot.borderColor = new Color(P.hex(it.tone)); dot.borderWidth = 2; }
    else dot.backgroundColor = new Color(P.hex('muted'), 0.35);
    if (labels && it.label) { const r = col.addStack(); r.size = new Size(d, 0); r.addSpacer(); const t = r.addText(String(it.label)); t.font = Font.systemFont(8); t.textColor = P.c('muted'); r.addSpacer(); }
  }
}

function sparkImg(b, width, height, P) {
  const pts = (b.points || []).map(Number).filter(function (x) { return isFinite(x); });
  if (pts.length < 2) return null;
  const hex = P.hex(b.tone || 'ok');
  const dc = new DrawContext(); dc.size = new Size(width, height); dc.opaque = false; dc.respectScreenScale = true;
  const lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts), span = hi - lo || 1, pad = 4;
  const xy = function (v, i) { return new Point(pad + i * (width - 2 * pad) / (pts.length - 1), pad + (1 - (v - lo) / span) * (height - 2 * pad)); };
  const area = new Path();
  area.move(new Point(pad, height));
  pts.forEach(function (v, i) { area.addLine(xy(v, i)); });
  area.addLine(new Point(width - pad, height)); area.closeSubpath();
  dc.addPath(area); dc.setFillColor(new Color(hex, 0.18)); dc.fillPath();
  const line = new Path();
  pts.forEach(function (v, i) { if (i === 0) line.move(xy(v, i)); else line.addLine(xy(v, i)); });
  dc.addPath(line); dc.setStrokeColor(new Color(hex)); dc.setLineWidth(2); dc.strokePath();
  const end = xy(pts[pts.length - 1], pts.length - 1);
  dc.setFillColor(new Color(hex)); dc.fillEllipse(new Rect(end.x - 3, end.y - 3, 6, 6));
  return dc.getImage();
}

function sparkEl(parent, b, width, height, P) {
  const img = sparkImg(b, width, height, P);
  if (!img) return;
  const im = parent.addImage(img); im.imageSize = new Size(width, height);
}

function imageEl(parent, img, s) {
  const im = parent.addImage(img); im.imageSize = new Size(s, s); im.cornerRadius = 12; im.applyFillingContentMode();
}

function bigEl(parent, big, size, P) {
  if (!big) return;
  const b = parent.addText(String(big.value)); b.font = Font.boldRoundedSystemFont(size); b.textColor = big.tone ? P.c(big.tone) : P.fg; b.minimumScaleFactor = 0.5; b.lineLimit = 1;
  const sub = [big.label, big.sub].filter(Boolean).join(' · ');
  if (sub) { const s = parent.addText(sub); s.font = Font.systemFont(11); s.textColor = P.c('muted'); s.lineLimit = 1; }
}

function rowsEl(parent, rows, width, P) {
  for (const r of rows) {
    const st = parent.addStack(); st.layoutHorizontally(); st.centerAlignContent(); if (width) st.size = new Size(width, 0);
    const l = st.addText(String(r.label)); l.font = Font.systemFont(12); l.textColor = P.c('muted'); l.lineLimit = 1;
    st.addSpacer();
    const v = st.addText(String(r.value)); v.font = Font.semiboldSystemFont(12); v.textColor = r.tone ? P.c(r.tone) : P.fg; v.lineLimit = 1;
  }
}

/** A doc with blocks: a fixed layout per size, the first block of each kind, skipped in priority order when it does not fit. */
function drawBlocks(res, family, P, imgs) {
  const snap = res.snap;
  const doc = snap.doc;
  const every = everyOf(snap);
  const w = new ListWidget();
  P.paint(w);
  w.setPadding(12, 14, 12, 14);
  const title = String(doc.title || (snap.widget && snap.widget.title) || (snap.app && snap.app.name) || CFG.name);
  // Known types only: a block this script does not know is skipped (later Macs may send more).
  const blocks = (doc.blocks || []).filter(function (b) { return b && (b.type === 'ring' || b.type === 'bar' || b.type === 'dots' || b.type === 'spark' || b.type === 'image'); });
  const of = function (t) { return blocks.filter(function (b) { return b.type === t; }); };
  const rings = of('ring');
  const ring = rings[0] || null;
  // Rings past the first are drawn as bars.
  const bars = rings.slice(1).concat(of('bar'));
  const spark = of('spark')[0] || null;
  const dots = of('dots')[0] || null;
  const imgB = of('image')[0] || null;
  const img = imgB && imgs[imgB.src] ? imgs[imgB.src] : null;
  const big = doc.fallback ? null : doc.big || null;
  const rows = (doc.fallback ? [] : doc.rows || []).slice(0, CFG.lim.rows[family] || 3);
  headerRow(w, doc, title, P, family === 'large');
  w.addSpacer(6);

  if (family === 'small') {
    if (ring) {
      const r = w.addStack(); r.layoutHorizontally(); r.addSpacer(); ringEl(r, ring, 72, 9, P, true); r.addSpacer();
      w.addSpacer(4);
      rowsEl(w, rows.slice(0, 1), 0, P);
    } else {
      bigEl(w, big, 30, P);
      w.addSpacer(4);
      if (spark) sparkEl(w, spark, 128, 30, P);
      else if (dots) dotsEl(w, dots, 12, P, true);
      else if (bars[0]) barEl(w, bars[0], 128, P);
      if (rows.length) w.addSpacer(4);
      rowsEl(w, rows.slice(0, spark || dots ? 1 : 2), 0, P);
    }
  } else if (family === 'medium') {
    const row = w.addStack(); row.layoutHorizontally(); row.topAlignContent();
    let left = null;
    if (ring) { ringEl(row, ring, 88, 10, P, false); left = 'ring'; }
    else if (img) { imageEl(row, img, 96); left = 'image'; }
    else if (spark) {
      const c = row.addStack(); c.layoutVertically();
      sparkEl(c, spark, 150, 70, P);
      if (spark.label) { const t = c.addText(String(spark.label)); t.font = Font.systemFont(10); t.textColor = P.c('muted'); }
      left = 'spark';
    }
    if (left) row.addSpacer(14);
    const col = row.addStack(); col.layoutVertically();
    const width = left ? (left === 'spark' ? 136 : 182) : 290;
    bigEl(col, big, 30, P);
    if (dots) { col.addSpacer(4); dotsEl(col, dots, 14, P, true); }
    if (bars.length) { for (const b of bars.slice(0, 2)) { col.addSpacer(6); barEl(col, b, width, P); } }
    else if (rows.length) { col.addSpacer(4); rowsEl(col, rows.slice(0, dots ? 2 : 3), width, P); }
  } else {
    // Large: hero, dots line, spark, image + rows; what does not fit drops from the end of
    // ring > bar > spark > dots > image > rows.
    let budget = 300;
    const heroH = ring ? 118 : (big ? 52 : 0) + Math.min(bars.length, 3) * 24;
    budget -= heroH;
    const barsN = Math.min(bars.length, 3);
    const useSpark = spark && budget >= 61; if (useSpark) budget -= 61;
    const useDots = dots && budget >= 20; if (useDots) budget -= 20;
    const useImg = img && budget >= 100;
    const rowsN = Math.min(rows.length, Math.max(0, Math.floor((useImg ? Math.max(budget, 100) : budget) / 17)));
    const hero = w.addStack(); hero.layoutHorizontally(); hero.topAlignContent();
    if (ring) { ringEl(hero, ring, 118, 13, P, false); hero.addSpacer(14); }
    const hc = hero.addStack(); hc.layoutVertically();
    bigEl(hc, big, ring ? 30 : 40, P);
    for (const b of bars.slice(0, barsN)) { hc.addSpacer(6); barEl(hc, b, ring ? 178 : 310, P); }
    if (useDots) {
      w.addSpacer(8);
      const d = w.addStack(); d.layoutHorizontally(); d.centerAlignContent();
      if (dots.label) { const t = d.addText(String(dots.label)); t.font = Font.systemFont(11); t.textColor = P.c('muted'); }
      d.addSpacer();
      dotsEl(d, dots, 13, P, false);
    }
    if (useSpark) {
      w.addSpacer(8);
      if (spark.label) {
        const s = w.addStack(); s.layoutHorizontally();
        const t = s.addText(String(spark.label)); t.font = Font.systemFont(11); t.textColor = P.c('muted');
        s.addSpacer();
        const last = (spark.points || [])[(spark.points || []).length - 1];
        const v = s.addText(n1(last)); v.font = Font.semiboldSystemFont(11); v.textColor = P.fg;
      }
      sparkEl(w, spark, 310, 40, P);
    }
    if (useImg || rowsN) {
      w.addSpacer(8);
      const bottom = w.addStack(); bottom.layoutHorizontally(); bottom.topAlignContent();
      if (useImg) { imageEl(bottom, img, 92); bottom.addSpacer(14); }
      const rc = bottom.addStack(); rc.layoutVertically(); rc.spacing = 3;
      rowsEl(rc, rows.slice(0, rowsN), useImg ? 204 : 310, P);
    }
  }
  w.addSpacer();
  footer(w, res, P, every);
  w.refreshAfterDate = new Date(Date.now() + every * 60000);
  return w;
}

// ─── The Threads widget (threads-widget T7): agent faces like a Telegram avatar widget ───

const REF_POST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REF_AUTHOR = /^(_super|_owner|[a-z0-9](?:[a-z0-9]|-(?!-))*)$/;
/** The ref's shape (src/lib/threads/ref-shape.ts splitRef): <project>:<author>:<ISO stamp>. */
function refOk(r) {
  if (typeof r !== 'string' || r.length > 400 || /[\n\r\0]/.test(r)) return false;
  const a = r.indexOf(':');
  if (a <= 0) return false;
  const b = r.indexOf(':', a + 1);
  if (b <= a + 1) return false;
  const vault = r.slice(0, a), author = r.slice(a + 1, b), id = r.slice(b + 1);
  if (vault !== vault.trim() || !REF_AUTHOR.test(author) || author.slice(-1) === '-' || !REF_POST.test(id) || isNaN(Date.parse(id))) return false;
  return true;
}
const ORIGIN = (/^https:\/\/[a-z0-9.-]+(:\d+)?/.exec(CFG.base) || [''])[0];
/** A tap's link, built here from this script's own address: never a URL taken from the answer. */
function linkOf(ref) {
  return refOk(ref) ? ORIGIN + '/#threads/post/' + encodeURIComponent(ref) : ORIGIN + '/#threads/unread';
}

const BG = dark ? '#1c1c1e' : '#ffffff';
const RED = '#ff3b30', ORANGE = '#ff9500', WHITE = '#ffffff', ONYX = '#202023', ORANGE_INK_LIGHT = '#a35200';

function imgOf(imgs, key) {
  const uri = key && imgs ? imgs[key] : null;
  if (typeof uri !== 'string' || uri.indexOf('data:image/jpeg;base64,') !== 0) return null;
  try { return Image.fromData(Data.fromBase64String(uri.slice(23))); } catch (e) { return null; }
}

/** A circle as a polygon, clockwise (cw) or not: a hole when drawn the other way round a rect. */
function circlePts(p, cx, cy, r, cw) {
  const n = 48;
  for (let i = 0; i <= n; i++) {
    const a = (cw ? i : n - i) / n * Math.PI * 2;
    const pt = new Point(cx + r * Math.cos(a), cy + r * Math.sin(a));
    if (i === 0) p.move(pt); else p.addLine(pt);
  }
  p.closeSubpath();
}

/** Paint everything of a square but its circle in the widget's background: a round picture. */
function roundCorners(dc, x, y, s, color) {
  const p = new Path();
  p.move(new Point(x - 1, y - 1)); p.addLine(new Point(x + s + 1, y - 1)); p.addLine(new Point(x + s + 1, y + s + 1)); p.addLine(new Point(x - 1, y + s + 1)); p.closeSubpath();
  circlePts(p, x + s / 2, y + s / 2, s / 2, false);
  dc.addPath(p); dc.setFillColor(new Color(color)); dc.fillPath();
}

function svgPath(d, map) {
  const t = String(d).match(/[MLHVQCZ]|-?\d*\.?\d+/g) || [];
  const p = new Path();
  let i = 0, x = 0, y = 0, cmd = '';
  const num = function () { return Number(t[i++]); };
  while (i < t.length) {
    if (/[MLHVQCZ]/.test(t[i])) cmd = t[i++];
    if (cmd === 'M') { x = num(); y = num(); p.move(map(x, y)); cmd = 'L'; }
    else if (cmd === 'L') { x = num(); y = num(); p.addLine(map(x, y)); }
    else if (cmd === 'H') { x = num(); p.addLine(map(x, y)); }
    else if (cmd === 'V') { y = num(); p.addLine(map(x, y)); }
    else if (cmd === 'Q') { const cx = num(), cy = num(); x = num(); y = num(); p.addQuadCurve(map(x, y), map(cx, cy)); }
    else if (cmd === 'C') { const ax = num(), ay = num(), bx = num(), by = num(); x = num(); y = num(); p.addCurve(map(x, y), map(ax, ay), map(bx, by)); }
    else if (cmd === 'Z') { p.closeSubpath(); cmd = ''; }
    else i++;
  }
  return p;
}

/** One agent figure (shape + tone) in a circle of side s at (x, y). */
function figureIn(dc, fig, x, y, s) {
  const tones = dark ? FIG.tones.dark : FIG.tones.light;
  const shape = FIG.draw[Math.abs(Number(fig.shape) || 0) % FIG.draw.length];
  const tone = tones[Math.abs(Number(fig.color) || 0) % tones.length];
  dc.setFillColor(new Color(tone, dark ? 0.3 : 0.18)); dc.fillEllipse(new Rect(x, y, s, s));
  const inner = s * 0.74, k = inner / FIG.frame[2], ox = x + (s - inner) / 2, oy = y + (s - inner) / 2;
  const map = function (px, py) { return new Point(ox + (px - FIG.frame[0]) * k, oy + (py - FIG.frame[1]) * k); };
  const b = shape.b;
  dc.setFillColor(new Color(tone)); dc.setStrokeColor(new Color(tone));
  if (b.d) { const p = svgPath(b.d, map); dc.addPath(p); dc.fillPath(); dc.addPath(p); dc.setLineWidth(b.w * k); dc.strokePath(); }
  else if (b.c) {
    const c = map(b.c[0], b.c[1]); dc.fillEllipse(new Rect(c.x - b.c[2] * k, c.y - b.c[2] * k, 2 * b.c[2] * k, 2 * b.c[2] * k));
    const bt = map(b.bite[0], b.bite[1]); dc.setFillColor(new Color(BG)); dc.fillEllipse(new Rect(bt.x - b.bite[2] * k, bt.y - b.bite[2] * k, 2 * b.bite[2] * k, 2 * b.bite[2] * k));
    dc.setFillColor(new Color(tone, dark ? 0.3 : 0.18)); dc.fillEllipse(new Rect(bt.x - b.bite[2] * k, bt.y - b.bite[2] * k, 2 * b.bite[2] * k, 2 * b.bite[2] * k));
    dc.setFillColor(new Color(tone));
  } else if (b.e) {
    const p = new Path(), rot = b.e[4] * Math.PI / 180;
    for (let i = 0; i <= 48; i++) {
      const a = i / 48 * Math.PI * 2, ex = b.e[2] * Math.cos(a), ey = b.e[3] * Math.sin(a);
      const pt = map(b.e[0] + ex * Math.cos(rot) - ey * Math.sin(rot), b.e[1] + ex * Math.sin(rot) + ey * Math.cos(rot));
      if (i === 0) p.move(pt); else p.addLine(pt);
    }
    p.closeSubpath(); dc.addPath(p); dc.fillPath();
  }
  dc.setFillColor(new Color(WHITE)); dc.setStrokeColor(new Color(WHITE));
  for (const e of shape.k) {
    if (e.r) { const p = new Path(); const o = map(e.r[0], e.r[1]); p.addRoundedRect(new Rect(o.x, o.y, e.r[2] * k, e.r[3] * k), e.r[4] * k, e.r[4] * k); dc.addPath(p); dc.fillPath(); }
    else { dc.addPath(svgPath(e.d, map)); dc.setLineWidth(e.w * k); dc.strokePath(); }
  }
  roundCorners(dc, x, y, s, BG);
}

/** The document glyph: a page with a folded corner and two lines. */
function docGlyph(dc, x, y, s, color) {
  const w = s * 0.62, h = s * 0.78, ox = x + (s - w) / 2, oy = y + (s - h) / 2, f = w * 0.34;
  const p = new Path();
  p.move(new Point(ox, oy)); p.addLine(new Point(ox + w - f, oy)); p.addLine(new Point(ox + w, oy + f)); p.addLine(new Point(ox + w, oy + h)); p.addLine(new Point(ox, oy + h)); p.closeSubpath();
  dc.addPath(p); dc.setStrokeColor(new Color(color)); dc.setLineWidth(Math.max(1.2, s * 0.08)); dc.strokePath();
  for (const t of [0.55, 0.75]) {
    const l = new Path(); l.move(new Point(ox + w * 0.22, oy + h * t)); l.addLine(new Point(ox + w * 0.78, oy + h * t));
    dc.addPath(l); dc.strokePath();
  }
}

/** A face's look: its picture (photo or logo on white), else its figure, else initials on its tone. */
function lookIn(dc, look, imgs, x, y, s) {
  const pic = look ? imgOf(imgs, look.img) : null;
  if (pic) {
    dc.setFillColor(new Color(WHITE)); dc.fillEllipse(new Rect(x, y, s, s));
    dc.drawImageInRect(pic, new Rect(x, y, s, s));
    roundCorners(dc, x, y, s, BG);
    return;
  }
  if (look && look.figure && typeof look.figure === 'object') { figureIn(dc, look.figure, x, y, s); return; }
  // Initials on the app's agent tint (mixed for white text), the same colour as in Threads.
  const tints = dark ? FIG.tints.dark : FIG.tints.light;
  dc.setFillColor(new Color(tints[Math.abs(Number(look && look.tone) || 0) % tints.length])); dc.fillEllipse(new Rect(x, y, s, s));
  dc.setTextColor(new Color(WHITE)); dc.setFont(Font.boldRoundedSystemFont(s * 0.36)); dc.setTextAlignedCenter();
  dc.drawTextInRect(String((look && look.initials) || '?').slice(0, 2), new Rect(x, y + s * 0.29, s, s * 0.5));
}

/** One face: a square image with the round look, its badge (top right) and its attachment chip (bottom right). */
function faceImg(face, imgs, S, dim) {
  const dc = new DrawContext(); dc.size = new Size(S, S); dc.opaque = false; dc.respectScreenScale = true;
  const c = S * 0.84, x0 = S * 0.04, y0 = S * 0.12;
  lookIn(dc, face.look, imgs, x0, y0, c);
  const ring = S * 0.035;
  if (face.attach && (face.attach.kind === 'image' || face.attach.kind === 'file')) {
    const ch = S * 0.36, cx = x0 + c - ch * 0.8, cy = y0 + c - ch * 0.8;
    dc.setFillColor(new Color(BG)); dc.fillEllipse(new Rect(cx - ring, cy - ring, ch + 2 * ring, ch + 2 * ring));
    const pic = face.attach.kind === 'image' ? imgOf(imgs, face.attach.img) : null;
    if (pic) { dc.drawImageInRect(pic, new Rect(cx, cy, ch, ch)); roundCorners(dc, cx, cy, ch, BG); }
    else { dc.setFillColor(new Color(WHITE)); dc.fillEllipse(new Rect(cx, cy, ch, ch)); docGlyph(dc, cx + ch * 0.2, cy + ch * 0.2, ch * 0.6, '#3a3a3c'); }
  }
  if (face.n > 0) {
    const bd = S * 0.34, bx = x0 + c - bd * 0.75, by = y0 - bd * 0.3;
    dc.setFillColor(new Color(BG)); dc.fillEllipse(new Rect(bx - ring, by - ring, bd + 2 * ring, bd + 2 * ring));
    dc.setFillColor(new Color(face.priority ? ORANGE : RED)); dc.fillEllipse(new Rect(bx, by, bd, bd));
    // A Priority count is dark on the orange (white on it is 2.2:1).
    dc.setTextColor(new Color(face.priority ? ONYX : WHITE)); dc.setFont(Font.boldRoundedSystemFont(bd * (face.n > 99 ? 0.42 : 0.6))); dc.setTextAlignedCenter();
    dc.drawTextInRect(face.n > 99 ? '99+' : String(face.n), new Rect(bx, by + bd * (face.n > 99 ? 0.24 : 0.14), bd, bd * 0.8));
  }
  if (dim) { dc.setFillColor(new Color(BG, 0.5)); dc.fillEllipse(new Rect(x0 - 1, y0 - 1, c + 2, c + 2)); }
  return dc.getImage();
}

/** "+N" or an empty dim circle. */
function slotImg(S, text) {
  const dc = new DrawContext(); dc.size = new Size(S, S); dc.opaque = false; dc.respectScreenScale = true;
  const c = S * 0.84, x0 = S * 0.04, y0 = S * 0.12;
  dc.setFillColor(new Color(dark ? '#3a3a3c' : '#e5e5ea', text ? 1 : 0.6)); dc.fillEllipse(new Rect(x0, y0, c, c));
  if (text) {
    dc.setTextColor(new Color(dark ? WHITE : '#111111')); dc.setFont(Font.boldRoundedSystemFont(c * 0.32)); dc.setTextAlignedCenter();
    dc.drawTextInRect(text, new Rect(x0, y0 + c * 0.3, c, c * 0.5));
  }
  return dc.getImage();
}

function hhmm(iso) {
  const d = new Date(Date.parse(iso));
  if (isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function shortAgo(iso) {
  const at = Date.parse(iso);
  if (isNaN(at)) return '';
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (m < 1) return 'şimdi';
  if (m < 60) return m + ' dk';
  const h = Math.round(m / 60);
  return h < 48 ? h + ' sa' : Math.round(h / 24) + ' gün';
}

/** The Threads widget: small 2x2 faces (one link), medium 4x2, large 4 faces and the 3 newest posts. */
function facesLayout(res, family, P) {
  const snap = res.snap;
  const T = snap.threads;
  const imgs = snap.imgs && typeof snap.imgs === 'object' ? snap.imgs : {};
  const every = everyOf(snap);
  // The last copy when the Mac is asleep, or when it answered but could not read Threads.
  const cached = !res.live || !!res.error;
  const w = new ListWidget();
  P.paint(w);
  w.url = linkOf(null);
  const faces = Array.isArray(T.faces) ? T.faces : [];
  const posts = Array.isArray(T.posts) ? T.posts : [];
  if (!(Number(T.count) > 0) || !faces.length) {
    w.setPadding(14, 14, 14, 14);
    w.addSpacer();
    const r = w.addStack(); r.layoutHorizontally(); r.addSpacer();
    let ok = null;
    try { ok = SFSymbol.named('checkmark.circle.fill'); } catch (e) { ok = null; }
    if (ok && ok.image) { const im = r.addImage(ok.image); im.imageSize = new Size(30, 30); im.tintColor = P.c('ok'); }
    r.addSpacer();
    w.addSpacer(6);
    centered(w, 'Hepsi okundu', Font.semiboldSystemFont(family === 'small' ? 14 : 16), P.fg);
    centered(w, "Threads'te yeni bir şey yok", Font.systemFont(family === 'small' ? 11 : 12), P.c('muted'));
    w.addSpacer();
    if (cached) footer(w, res, P, every);
    w.refreshAfterDate = new Date(Date.now() + every * 60000);
    return w;
  }
  const slots = family === 'medium' ? 8 : 4;
  const total = faces.length + (Number(T.more) || 0);
  const shown = total > slots ? faces.slice(0, slots - 1) : faces.slice(0, slots);
  const plus = total > slots ? total - (slots - 1) : 0;
  const cells = shown.map(function (f) { return { f: f }; });
  if (plus) cells.push({ plus: plus });
  while (cells.length < slots) cells.push({ empty: true });
  const cols = family === 'small' ? 2 : 4;
  const S = family === 'small' ? 62 : 70;
  w.setPadding(family === 'small' ? 8 : 10, 10, family === 'large' ? 12 : 8, 10);
  for (let r = 0; r * cols < cells.length; r++) {
    const row = w.addStack(); row.layoutHorizontally(); row.centerAlignContent();
    row.addSpacer();
    cells.slice(r * cols, r * cols + cols).forEach(function (cell, i) {
      if (i > 0) row.addSpacer();
      const st = row.addStack(); st.size = new Size(S, S);
      st.backgroundImage = cell.f ? faceImg(cell.f, imgs, S, cached) : slotImg(S, cell.plus ? '+' + cell.plus : '');
      if (family !== 'small' && cell.f) st.url = linkOf(cell.f.open);
    });
    row.addSpacer();
  }
  if (family === 'large' && posts.length) {
    w.addSpacer(8);
    posts.slice(0, 3).forEach(function (p, i) {
      if (i > 0) w.addSpacer(8);
      const row = w.addStack(); row.layoutHorizontally(); row.topAlignContent(); row.url = linkOf(p.ref);
      const fdc = new DrawContext(); fdc.size = new Size(30, 30); fdc.opaque = false; fdc.respectScreenScale = true;
      lookIn(fdc, p.look, imgs, 0, 0, 30);
      const fi = row.addImage(fdc.getImage()); fi.imageSize = new Size(30, 30);
      row.addSpacer(10);
      const col = row.addStack(); col.layoutVertically();
      const meta = col.addText([p.who, p.project, shortAgo(p.at)].filter(Boolean).join(' · '));
      meta.font = Font.systemFont(11); meta.textColor = P.c('muted'); meta.lineLimit = 1;
      const tl = col.addStack(); tl.layoutHorizontally(); tl.centerAlignContent();
      if (p.priority) {
        const chip = tl.addStack(); chip.setPadding(1, 5, 1, 5); chip.cornerRadius = 5; chip.backgroundColor = new Color(ORANGE, 0.2);
        const ct = chip.addText('Öncelikli'); ct.font = Font.semiboldSystemFont(11); ct.textColor = new Color(dark ? ORANGE : ORANGE_INK_LIGHT); ct.lineLimit = 1;
        tl.addSpacer(5);
      }
      const tt = tl.addText(String(p.title || '')); tt.font = Font.semiboldSystemFont(13); tt.textColor = P.fg; tt.lineLimit = 1;
      if (p.snippet) { const sn = col.addText(String(p.snippet)); sn.font = Font.systemFont(12); sn.textColor = P.c('muted'); sn.lineLimit = 2; }
      if (p.attach && (p.attach.kind === 'image' || p.attach.kind === 'file')) {
        row.addSpacer(8);
        const pic = p.attach.kind === 'image' ? imgOf(imgs, p.attach.img) : null;
        if (pic) { const im = row.addImage(pic); im.imageSize = new Size(44, 44); im.cornerRadius = 8; im.applyFillingContentMode(); }
        else {
          const box = row.addStack(); box.size = new Size(44, 44); box.cornerRadius = 8; box.backgroundColor = new Color(P.hex('accent'), 0.16); box.layoutVertically();
          const gdc = new DrawContext(); gdc.size = new Size(18, 18); gdc.opaque = false; gdc.respectScreenScale = true;
          docGlyph(gdc, 0, 0, 18, P.hex('accent'));
          box.addSpacer(5);
          const gr = box.addStack(); gr.addSpacer(); const gi = gr.addImage(gdc.getImage()); gi.imageSize = new Size(18, 18); gr.addSpacer();
          const ext = String((p.attach.ext || '')).toUpperCase().slice(0, 5);
          if (ext) centered(box, ext, Font.semiboldSystemFont(11), P.c('accent'));
        }
      }
    });
  }
  w.addSpacer();
  if (cached) {
    const at = hhmm(snap.fetchedAt);
    const foot = w.addText(res.code === 404 ? "Mac'te kapalı" : (res.live ? 'Okunamadı' : 'Mac uykuda') + (at ? ' · son bakış ' + at : ''));
    foot.font = Font.systemFont(10); foot.textColor = P.c('muted'); foot.lineLimit = 1; foot.centerAlignText();
  }
  w.refreshAfterDate = new Date(Date.now() + every * 60000);
  return w;
}

// ─── Insight widgets (insight-widget D6, D11, D12) ───

const MONTHS_TR = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const SINCE_TR = { daily: 'dünden', weekly: 'geçen hafta', monthly: 'geçen ay' };
const REF_RE = /^[0-9a-f]{16}$/;

function fmtNum(v) {
  const n = Number(v);
  if (!isFinite(n)) return '—';
  try { return n.toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) < 100 ? 1 : 0 }); } catch (e) { return String(Math.round(n * 10) / 10); }
}

function dayTr(iso) {
  const d = new Date(Date.parse(iso));
  return isNaN(d.getTime()) ? '' : d.getDate() + ' ' + MONTHS_TR[d.getMonth()];
}

/** The sheet link and the refresh link, only from the install origin and a 16-hex ref; else none. */
function labLinks(ref) {
  if (typeof CFG.origin !== 'string' || CFG.origin.indexOf('https://') !== 0 || typeof ref !== 'string' || !REF_RE.test(ref)) return null;
  const sheet = CFG.origin + '/#widgets/insight/' + ref;
  return { sheet: sheet, refresh: sheet + '/yenile' };
}

/** D12: amber when failing, or stale/never and not manual. */
function labTone(h) {
  if (h.failing) return 'warn';
  return h.freshness !== 'fresh' && !h.manual ? 'warn' : 'quiet';
}

/** The foot: why the copy is old, or the data's state (D6). */
function labFoot(res, h, project, family) {
  const snap = res.snap;
  const at = snap.fetchedAt ? Date.parse(snap.fetchedAt) : NaN;
  const when = isNaN(at) ? '' : ago(Math.max(0, Date.now() - at));
  if (res.code === 404) return { text: "Mac'te kapalı" + (when ? ' · son ' + when : ''), tone: 'warn' };
  if (!res.live) return { text: "Mac'e ulaşılamıyor" + (when ? ' · son ' + when : ''), tone: 'warn' };
  const dataAgo = typeof h.ageMin === 'number' ? ago(h.ageMin * 60000) : '';
  if (h.failing) return { text: '⚠ Güncellenemedi' + (h.lastOkAt ? ' · son veri ' + dayTr(h.lastOkAt) : ''), tone: 'warn' };
  if (h.freshness === 'never') return { text: project, tone: 'muted' };
  if (h.manual) return { text: 'Elle güncellenir' + (h.lastOkAt ? ' · ' + dayTr(h.lastOkAt) : ''), tone: 'muted' };
  if (h.freshness === 'stale') return { text: dataAgo + ' güncellendi', tone: 'warn' };
  return { text: family === 'small' ? dataAgo : [project, dataAgo].filter(Boolean).join(' · '), tone: 'muted' };
}

function refreshEl(parent, tone, P, url) {
  const b = parent.addStack(); b.size = new Size(26, 26); b.cornerRadius = 13; b.centerAlignContent();
  b.backgroundColor = new Color(P.hex(tone === 'warn' ? 'warn' : 'muted'), 0.22);
  let sym = null;
  try { sym = SFSymbol.named('arrow.clockwise'); } catch (e) { sym = null; }
  if (sym && sym.image) { const im = b.addImage(sym.image); im.imageSize = new Size(13, 13); im.tintColor = P.c(tone === 'warn' ? 'warn' : 'muted'); }
  else { const t = b.addText('↻'); t.font = Font.boldSystemFont(13); t.textColor = P.c(tone === 'warn' ? 'warn' : 'muted'); }
  if (url) b.url = url;
  return b;
}

function partsEl(parent, parts, width, P, render) {
  for (const p of parts) {
    const row = parent.addStack(); row.layoutHorizontally(); row.size = new Size(width, 0); row.centerAlignContent();
    const l = row.addText(String(p.label)); l.font = Font.systemFont(12); l.textColor = P.c('muted'); l.lineLimit = 1;
    row.addSpacer();
    const share = typeof p.share === 'number' && isFinite(p.share) ? Math.max(0, Math.min(1, p.share)) : null;
    const v = row.addText(fmtNum(p.value) + (render === 'pie' && share !== null ? ' · %' + Math.round(share * 100) : ''));
    v.font = Font.semiboldSystemFont(12); v.textColor = P.fg; v.lineLimit = 1;
    if (share !== null) {
      parent.addSpacer(2);
      const track = parent.addStack(); track.layoutHorizontally(); track.size = new Size(width, 4); track.cornerRadius = 2; track.backgroundColor = new Color(P.hex('accent'), P.track);
      const fill = track.addStack(); fill.size = new Size(Math.max(4, Math.round(width * share)), 4); fill.cornerRadius = 2; fill.backgroundColor = new Color(P.hex('accent'));
      track.addSpacer();
    }
    parent.addSpacer(4);
  }
}

/** An insight answer drawn from its raw headline, per size (D11), with its refresh link (D12). */
function labLayout(res, family, P) {
  const snap = res.snap;
  const h = snap.headline;
  const project = String((snap.app && snap.app.name) || '');
  const every = everyOf(snap);
  const small = family === 'small';
  const tone = labTone(h);
  const links = labLinks(snap.ref);
  // A fresh small face has no room for it, and a small widget is one tap target anyway.
  const showRefresh = !(small && h.freshness === 'fresh' && !h.failing);
  const w = new ListWidget();
  P.paint(w);
  w.setPadding(12, 14, 12, 14);
  if (links) w.url = small && showRefresh && tone === 'warn' ? links.refresh : links.sheet;
  const head = w.addStack(); head.layoutHorizontally(); head.topAlignContent();
  const t = head.addText(String(h.title || CFG.name)); t.font = Font.semiboldSystemFont(13); t.textColor = P.c('muted'); t.lineLimit = small ? 1 : 2;
  head.addSpacer();
  if (showRefresh && !small) refreshEl(head, tone, P, links ? links.refresh : null);
  else if (showRefresh && small && tone === 'warn') refreshEl(head, tone, P, null);
  w.addSpacer(4);
  if (h.freshness === 'never' || h.value === null || h.value === undefined) {
    const n = w.addText('Henüz veri yok'); n.font = Font.semiboldSystemFont(small ? 15 : 17); n.textColor = P.fg; n.lineLimit = 1;
    if (!small) { const s2 = w.addText("Lab bu insight'ı ilk kez çekince burada görünür."); s2.font = Font.systemFont(12); s2.textColor = P.c('muted'); s2.lineLimit = 2; }
  } else {
    const pts = (h.points || []).map(Number).filter(function (x) { return isFinite(x); });
    const spark = pts.length >= CFG.lim.sparkMin ? { points: pts, tone: 'accent' } : null;
    const row = w.addStack(); row.layoutHorizontally(); row.centerAlignContent();
    const col = row.addStack(); col.layoutVertically();
    const fig = col.addStack(); fig.layoutHorizontally();
    const big = fig.addText(fmtNum(h.value)); big.font = Font.boldRoundedSystemFont(small ? 30 : family === 'large' ? 40 : 34); big.textColor = P.fg; big.minimumScaleFactor = 0.5; big.lineLimit = 1;
    if (h.unit) { fig.addSpacer(4); const u = fig.addText(String(h.unit)); u.font = Font.mediumSystemFont(small ? 12 : 14); u.textColor = P.c('muted'); u.lineLimit = 1; }
    if (h.prev !== null && h.prev !== undefined && isFinite(Number(h.prev))) {
      const d = Number(h.value) - Number(h.prev);
      const ch = col.addStack(); ch.layoutHorizontally();
      const arrow = ch.addText((d > 0 ? '▲ ' : d < 0 ? '▼ ' : '= ') + fmtNum(Math.abs(d)));
      arrow.font = Font.semiboldSystemFont(12); arrow.textColor = P.c(d > 0 ? 'ok' : d < 0 ? 'bad' : 'muted'); arrow.lineLimit = 1;
      const word = SINCE_TR[h.granularity];
      if (word) { ch.addSpacer(4); const wd = ch.addText(word); wd.font = Font.systemFont(12); wd.textColor = P.c('muted'); wd.lineLimit = 1; }
    }
    if (family === 'medium' && spark) { row.addSpacer(10); sparkEl(row, spark, 130, 56, P); }
    if (family === 'large') {
      w.addSpacer(8);
      const parts = Array.isArray(h.parts) ? h.parts : [];
      if (parts.length) partsEl(w, parts.slice(0, h.render === 'funnel' ? 9 : 5), 310, P, h.render);
      else if (spark) sparkEl(w, spark, 310, 110, P);
    }
  }
  w.addSpacer();
  const f = labFoot(res, h, project, family);
  if (f.text) { const ft = w.addText(f.text); ft.font = Font.systemFont(10); ft.textColor = P.c(f.tone); ft.lineLimit = 1; }
  w.refreshAfterDate = new Date(Date.now() + every * 60000);
  return w;
}

function draw(res, family, imgs) {
  const snap = res.snap;
  const doc = snap && snap.doc ? snap.doc : null;
  const P = pal(snap && snap.headline ? null : doc);
  if (BAD_PARAM) return drawNote(P, CFG.name, 'Parametre geçersiz', 'Widget adı: a-z, rakam ve - (ör. kilo)');
  if (snap && snap.widget && snap.widget.id === 'threads') {
    if (snap.threads && typeof snap.threads === 'object') return facesLayout(res, family, P);
    return drawNote(P, 'Threads', res.code === 404 ? "Bu widget Mac'te kapalı" : "Mac'e ulaşılamadı", res.code === 404 ? "Mac'te Widgets'tan yeniden ekle" : 'dreamcontext açık mı?');
  }
  const sizes = snap && snap.widget && Array.isArray(snap.widget.sizes) ? snap.widget.sizes : null;
  if (snap && sizes && sizes.length && sizes.indexOf(family) < 0) {
    return drawNote(P, String((snap.widget && snap.widget.title) || CFG.name), 'Bu widget ' + (SIZE_TR[family] || family) + ' için değil', sizes.map(function (s) { return SIZE_TR[s] || s; }).join(', '));
  }
  if (snap && snap.headline && typeof snap.headline === 'object') return labLayout(res, family, P);
  if (doc && Array.isArray(doc.blocks) && doc.blocks.length) return drawBlocks(res, family, P, imgs);
  return drawText(res, family, P);
}

const family = config.widgetFamily || 'medium';
const res = BAD_PARAM ? { snap: null, live: false, code: 0 } : await load();
const imgs = {};
if (family !== 'small' && res.snap && res.snap.doc && Array.isArray(res.snap.doc.blocks)) {
  for (const b of res.snap.doc.blocks) {
    if (b && b.type === 'image' && typeof b.src === 'string' && IMG_RE.test(b.src) && !imgs[b.src]) imgs[b.src] = await loadImg(b.src);
  }
}
const widget = draw(res, family, imgs);
// A tap opens dreamcontext on the phone at this widget, never Scriptable: a link set here wins over
// the widget's own "When Interacting" choice, so the owner is never asked (owner 2026-12-12).
// A face that links somewhere of its own (Threads, an insight) keeps its link.
const TAP_ID = res.snap && res.snap.widget && ID_RE.test(String(res.snap.widget.id || '')) ? String(res.snap.widget.id) : WID;
if (!widget.url && typeof CFG.tap === 'string' && CFG.tap.indexOf('https://') === 0) widget.url = CFG.tap + (TAP_ID ? encodeURIComponent(TAP_ID) : '');
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
`;
