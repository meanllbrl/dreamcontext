// pieces.js — ready-made drawings from public Excalidraw libraries, placed by name.
//
// A `piece` is one item of a library the owner chose (2026-12-13, the "Çizim bileşenleri" board):
// a flow-chart shape, a decision with yes/no branches, a database, a robot, a stick figure, a
// speech bubble, a wireframe alert, a file icon. They live as data in ./pieces/<library>.json
// (vendored by scripts/diagrams/vendor-draw-pieces.mjs, each file naming its source, authors and
// licence), so an agent places a finished part instead of redrawing it from rectangles every time.
//
//   { "type": "piece", "name": "flow/database", "label": "Orders" }
//   { "type": "piece", "name": "figure/robot", "h": 80, "caption": "Claude" }
//   { "type": "piece", "name": "decision/sideways", "label": "Paid?", "yes": "evet", "no": "hayır" }
//
// Size: `w` and/or `h` (both = stretch), else `scale`, else the piece's own default. Text: `label`
// fills the piece's label slot (inside a shape) or, for a piece without one, becomes a caption
// under it; `caption` is always under it; `note`, `kind`, `yes`, `no` fill those slots where the
// piece has them. `color` (a palette name) recolours a shape's lines and fills; with `fill: true`
// an outline-only shape is filled with the colour as well.
const fs = require('fs');
const path = require('path');
const STYLE = require('./style.js');

const DIR = path.join(__dirname, 'pieces');
const { pal, box, measureText, wrapToWidth, FONT, LH, MUTED } = STYLE;

let _cat = null;
/** Every piece by name, with its library's source, authors and licence. Read once. */
function catalog() {
  if (_cat) return _cat;
  const cat = new Map();
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
  for (const f of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    const lib = { library: doc.library, source: doc.source, authors: doc.authors, license: doc.license, attribution: doc.attribution || null };
    for (const [name, p] of Object.entries(doc.pieces)) {
      if (cat.has(name)) throw new Error(`piece ${name} is in two libraries`);
      cat.set(name, Object.assign({ name, lib }, p));
    }
  }
  _cat = cat;
  return cat;
}

/** Piece names, optionally only one group (`flow`, `arch`, `figure` …). */
function pieceNames(group) {
  const all = [...catalog().keys()];
  return group ? all.filter((n) => n.startsWith(group + '/')) : all;
}

/** The nearest names to a mistyped one, so the error teaches the right name. */
function suggest(name) {
  const [g, k = ''] = String(name).split('/');
  const all = pieceNames();
  const sameGroup = all.filter((n) => n.startsWith(g + '/'));
  const byKey = all.filter((n) => k && n.split('/')[1].includes(k));
  const pick = (byKey.length ? byKey : sameGroup).slice(0, 12);
  return pick.length ? pick.join(', ') : [...new Set(all.map((n) => n.split('/')[0]))].map((x) => x + '/…').join(', ');
}

let _pc = 0;

// Scale factors from the spec's size, else the piece's default size.
function scaleOf(p, o) {
  const pick = (s) => {
    if (s.w != null && s.h != null) return [s.w / p.w, s.h / p.h];
    if (s.w != null) return [s.w / p.w, s.w / p.w];
    if (s.h != null) return [s.h / p.h, s.h / p.h];
    if (s.scale != null) return [s.scale, s.scale];
    return null;
  };
  return pick({ w: o.w, h: o.h, scale: o.scale }) || pick(p.size || {}) || [1, 1];
}

/** A text the piece carries, centred where the library had it (or in `area`), wrapped to fit. */
function placedText(text, cx, cy, maxW, fontSize, color, group, wrappedAlready) {
  const fs = Math.max(9, Math.round(fontSize));
  const wrapped = wrappedAlready ? String(text) : wrapToWidth(String(text), fs, Math.max(20, maxW));
  const lines = wrapped.split('\n');
  const w = Math.min(Math.max(20, maxW), Math.max(...lines.map((l) => measureText(l, fs))) + 4);
  const h = lines.length * fs * LH;
  return { type: 'text', x: cx - w / 2, y: cy - h / 2, text: wrapped, fontSize: fs, color, width: w, align: 'center', fontFamily: FONT.sans, group };
}

function piece(o) {
  const p = catalog().get(o.name);
  if (!p) throw new Error(`unknown piece '${o.name}'. Try: ${suggest(o.name)} (all: \`dreamcontext whiteboard kit --pieces\`)`);
  const x = o.x || 0, y = o.y || 0;
  const [sx, sy] = scaleOf(p, o);
  const fsScale = Math.min(sx, sy);
  const W = p.w * sx, H = p.h * sy;
  const group = o.group || `pc${++_pc}-${o.name.replace(/\W+/g, '-')}`;
  const tint = o.color ? pal(o.color) : null;
  const fills = { label: o.label, note: o.note, kind: o.kind, yes: o.yes, no: o.no };
  const used = new Set();
  const late = [];
  const out = [];
  for (const e of p.elements) {
    if (e.type === 'text') {
      const val = e.slot ? fills[e.slot] : undefined;
      if (e.slot) used.add(e.slot);
      if (val == null && e.blank) continue;           // an empty slot: the shape stays clean
      const cx = x + (e.x + e.width / 2) * sx, cy = y + (e.y + e.height / 2) * sy;
      // A piece drawn larger keeps its words at a reading size, never a headline.
      const size = o.fontSize && e.slot === 'label' ? o.fontSize : Math.min(e.fontSize * fsScale, Math.max(e.fontSize, 20));
      const ink = tint ? '#1e1e1e' : e.color;
      if (val == null) {
        out.push(placedText(e.text, cx, cy, Math.max(e.width * sx + 8, measureText(e.text.split('\n')[0], Math.max(9, Math.round(size))) + 4), size, ink, group));
        continue;
      }
      // A filled slot goes through fitInShape, the ONE fit every piece word uses: the room the
      // library left for its word (slotRoom), measured as the shape's real inner width at each
      // line's height. Alone in an outline (a flow diamond, a badge, a cylinder) the outline itself
      // is the shape; sharing it (a dialog's button, a key-value table) or outside every outline (a
      // server's name under its icon) the shape is the free band centred on the word, from its
      // place down to the next thing under it. A name that cannot sit there in whole words goes
      // under the whole piece as a caption: it never crosses the drawing. A flow step (`inside`)
      // always keeps its name inside its shape, at the smallest size if it must.
      const room = slotRoom(p, e, sx);
      // A word the library set flush left (a select's value, a name beside an icon) keeps its edge:
      // its room runs from that edge to the nearest wall on the open side, not symmetric around it.
      const anchor = e.align === 'left' ? 'left' : e.align === 'right' ? 'right' : null;
      let fx = cx, half = room.half * sx;
      if (anchor) {
        const a = anchor === 'left' ? x + e.x * sx : x + room.left * sx;
        const b = anchor === 'left' ? x + room.right * sx : x + (e.x + e.width) * sx;
        if (b - a > 2 * half) { fx = (a + b) / 2; half = (b - a) / 2; }
      }
      // The shape is EVERY outline around the word, by its real geometry (a diamond's slanted
      // edges, an ellipse, a stack of cards), and, when it shares its outline, the free band too.
      const walls = room.encs.map((w) => shapeOf(w, x, y, sx, sy, fx));
      if (!room.alone) walls.push({ x0: fx - half, y0: y + e.y * sy, x1: fx + half, y1: y + room.y1 * sy, halfAt: () => half });
      const shape = intersect(walls);
      const edge = fx !== cx ? { anchor, at: anchor === 'left' ? fx - half : fx + half } : null;
      // A word no longer than the library's own (and drawn there) keeps the library's room: it sat there.
      const libWord = String(e.text).split('\n')[0];
      const keepsPlace = !e.blank && measureText(String(val), Math.max(9, Math.round(size))) <= measureText(libWord, Math.max(9, Math.round(size)));
      const t = fitInShape(String(val), shape, size, ink, group, { cx: fx, edge, cy: room.alone ? cy : null, pad: 0.92, slack: keepsPlace ? measureText(libWord, Math.max(9, Math.round(size))) + 4 : 0 })
        || (o.inside ? fitInShape(String(val), shape, 9, ink, group, { cx: fx, edge, cy, pad: 1, force: true }) : null);
      if (t) out.push(t); else late.push(String(val));   // under the whole piece, with the captions
      continue;
    }
    const s = Object.assign({}, e, { x: x + e.x * sx, y: y + e.y * sy, group });
    if (e.width != null) s.width = e.width * sx;
    if (e.height != null) s.height = e.height * sy;
    if (e.points) s.points = e.points.map(([px, py]) => [px * sx, py * sy]);
    if (tint) {
      s.strokeColor = tint.stroke;
      // `fill`: an outline-only shape gets the colour's fill too (a flow step reads like a card).
      if (e.backgroundColor) s.backgroundColor = tint.fill;
      else if (o.fill && closed(e)) {
        s.backgroundColor = tint.fill;
        // A library outline drawn by hand ends a few pixels short of its start: close it, or
        // Excalidraw leaves the fill out.
        if (s.points) s.points = s.points.slice(0, -1).concat([s.points[0]]);
      }
    }
    out.push(s);
  }
  // A label with no slot in the piece: inside the piece's label box (a bubble), else under it.
  // Every caption starts under EVERY word the piece has printed so far (a label that grew down past
  // the drawing included), at measured line heights, so a name and a subtitle never stack up.
  let bottom = Math.max(y + H, ...out.filter((e) => e.type === 'text').map((e) => e.y + textH(e)));
  const under = (text) => { const c = caption(text, x, bottom, W, o.captionSize, group); out.push(c); bottom = c.y + textH(c); };
  late.forEach(under);
  if (o.label != null && !used.has('label')) {
    if (p.labelBox) {
      const [a, b, c, d] = p.labelBox;
      // Through the same fit, the bubble's label box as its shape: a long thought never crosses it.
      const bx0 = x + W * a, bx1 = x + W * c, by0 = y + H * b, by1 = y + H * d;
      const band = { x0: bx0, y0: by0, x1: bx1, y1: by1, halfAt: (yy) => (yy < by0 - 0.5 || yy > by1 + 0.5 ? 0 : (bx1 - bx0) / 2) };
      const bcx = (bx0 + bx1) / 2, bcy = (by0 + by1) / 2;
      // A cloud is a UNION of puffs over a body: its room is its largest part, never the puffs'
      // intersection (that is one puff wide). A speech bubble has one outline, so the same rule holds.
      const area = (w) => (w.x1 - w.x0) * (w.y1 - w.y0);
      const walls = p.elements.filter((w) => w.type !== 'text' && closed(w)).map((w) => shapeOf(w, x, y, sx, sy, bcx)).filter((w) => w.contains(bcx, bcy))
        .sort((u, v) => area(v) - area(u)).slice(0, 1);
      const t = fitInShape(String(o.label), intersect([band, ...walls]), o.fontSize || 16, '#1e1e1e', group, { cy: (by0 + by1) / 2, pad: 1 });
      if (t) out.push(t); else under(o.label);
    } else under(o.label);
  }
  if (o.caption != null) under(o.caption);
  const texts = out.filter((e) => e.type === 'text');
  const left = Math.min(x, ...texts.map((e) => e.x));
  const right = Math.max(x + W, ...texts.map((e) => e.x + e.width));
  // The box holds every word the piece prints (a library label can sit a little past its outline).
  const top = Math.min(y, ...texts.map((e) => e.y));
  const low = Math.max(bottom, ...texts.map((e) => e.y + textH(e)));
  return box(out, left, top, right - left, low - top);
}

// --- fitInShape: the one text fit of every piece word -------------------------------------------
// `shape` = { x0, y0, x1, y1, halfAt(y) } in board coordinates: halfAt(y) is the free half-width
// around `cx` at height y (a diamond and an ellipse narrow toward their ends, a polygon follows
// its edges, a band is constant). The words are wrapped in whole words and shrunk from `fontSize`
// to 9px until EVERY line fits the shape's width at its own top and bottom, and the block fits
// between y0 and y1 (centred on `cy` when given, else from y0 down). Line heights are the measured
// ones (fontSize x LH), the same the box and the build check use. Returns the text element, or null
// when no size fits (`force`: the smallest-size wrap anyway, for a flow step that must keep its
// name). `slack`: a width the word may always take (the library's own word sat there).
function fitInShape(text, shape, fontSize, ink, group, o = {}) {
  const { x0, y0, x1, y1, halfAt } = shape;
  const cx = o.cx != null ? o.cx : (x0 + x1) / 2;
  const pad = o.pad != null ? o.pad : 0.92;
  const words = String(text).split(/\s+/).filter(Boolean);
  const whole = (lines) => lines.join(' ').split(/\s+/).every((tk) => words.includes(tk) || words.some((wd) => wd.includes('-') && wd.includes(tk)));
  const room = (ya, yb) => Math.max(o.slack || 0, 2 * Math.min(halfAt(ya), halfAt(yb)) * pad);
  const place = (lines, fs) => {
    const lh = fs * LH, th = lines.length * lh;
    let top = o.cy != null ? o.cy - th / 2 : y0;
    if (Number.isFinite(y1)) top = Math.min(top, y1 - th);
    top = Math.max(top, y0);
    return { top, th, lh };
  };
  const make = (lines, fs, top) => {
    const w = Math.max(...lines.map((l) => measureText(l, fs))) + 2;
    // `edge`: the block keeps the library's flush edge (left or right) instead of centring on cx.
    const e = o.edge;
    const tx = e ? (e.anchor === 'left' ? e.at : e.at - w) : cx - w / 2;
    return { type: 'text', x: tx, y: top, text: lines.join('\n'), fontSize: fs, color: ink, width: w, align: e ? e.anchor : 'center', fontFamily: FONT.sans, group };
  };
  const start = Math.max(9, Math.round(fontSize));
  const widest = Math.max(o.slack || 0, 2 * halfAt(o.cy != null ? o.cy : y0) * pad);
  for (let fs = start; fs >= 9; fs--) {
    // The widest wrap first (fewest lines), then narrower ones: in a diamond or an ellipse a block of
    // more, shorter lines can fit where fewer, longer ones cross the slanted edges.
    for (let k = 0; k < 10; k++) {
      const avail = widest * (1 - k * 0.08);
      if (avail < 8) break;
      const lines = wrapToWidth(String(text), fs, avail).split('\n');
      if (!whole(lines)) continue;
      const { top, th, lh } = place(lines, fs);
      if (Number.isFinite(y1) && th > y1 - y0 + 0.5) continue;
      if (lines.every((l, i) => measureText(l, fs) + 2 <= room(top + i * lh, top + (i + 1) * lh) + 0.5)) return make(lines, fs, top);
    }
  }
  if (!o.force) return null;
  const lines = wrapToWidth(String(text), 9, Math.max(20, widest)).split('\n');
  return make(lines, 9, place(lines, 9).top);
}

// One closed outline as a shape for fitInShape: its free half-width around x=cx at height y.
function shapeOf(e, x, y, sx, sy, cx) {
  const [a, b, c, d] = extentOf(e).map((v, i) => (i % 2 ? y + v * sy : x + v * sx));
  const mx = (a + c) / 2, my = (b + d) / 2, rw = (c - a) / 2, rh = (d - b) / 2;
  let span;   // y -> [left, right] of the outline at that height
  if (e.type === 'diamond') span = (yy) => { const k = Math.max(0, 1 - Math.abs(yy - my) / rh); return [mx - rw * k, mx + rw * k]; };
  else if (e.type === 'ellipse') span = (yy) => { const f = (yy - my) / rh; const k = Math.sqrt(Math.max(0, 1 - f * f)); return [mx - rw * k, mx + rw * k]; };
  else if (e.type === 'rectangle') span = (yy) => (yy < b - 0.5 || yy > d + 0.5 ? [mx, mx] : [a, c]);
  else {
    // A closed line (a cylinder, a parallelogram, a document's wave): cross its edges at that height
    // and keep the inside stretch that holds px (a wave can cut the inside in two).
    const pts = e.points.map(([px, py]) => [x + (e.x + px) * sx, y + (e.y + py) * sy]);
    pts.push(pts[0]);                                     // a hand-drawn outline ends near its start: close it
    span = (yy, px) => {
      const xs = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const [p1, p2] = [pts[i], pts[i + 1]];
        if ((p1[1] <= yy && yy < p2[1]) || (p2[1] <= yy && yy < p1[1])) xs.push(p1[0] + (p2[0] - p1[0]) * (yy - p1[1]) / (p2[1] - p1[1]));
      }
      xs.sort((u, v) => u - v);
      for (let i = 0; i + 1 < xs.length; i += 2) if (px >= xs[i] - 0.5 && px <= xs[i + 1] + 0.5) return [xs[i], xs[i + 1]];
      return null;                                         // px is outside the outline at that height
    };
  }
  return {
    x0: a, y0: b, x1: c, y1: d,
    halfAt: (yy) => { const c0 = cx != null ? cx : mx; const s = span(yy, c0); if (!s) return 0; const [l, r] = s; return Math.max(0, Math.min(c0 - l, r - c0)); },
    contains: (px, py) => { if (py < b || py > d) return false; const s = span(py, px); if (!s) return false; const [l, r] = s; return px >= l - 0.5 && px <= r + 0.5; },
  };
}
// Shapes laid over each other: the room all of them leave.
function intersect(shapes) {
  return {
    x0: Math.max(...shapes.map((q) => q.x0)), y0: Math.max(...shapes.map((q) => q.y0)),
    x1: Math.min(...shapes.map((q) => q.x1)), y1: Math.min(...shapes.map((q) => q.y1)),
    halfAt: (yy) => Math.min(...shapes.map((q) => q.halfAt(yy))),
  };
}

// The space a library text's slot may fill, in the library's own coordinates: the smallest closed
// outline around it (encEl), or, outside every outline, the word's own band open below. Then
// `half`, the free half-width centred on the word (to the nearest drawing or text left and right
// of it at its height), `y0`/`y1` the outline's top and the first thing under the word
// (or the outline's bottom), and `alone` when nothing else is drawn inside that outline.
function extentOf(e) {
  if (e.points) {
    const xs = e.points.map((q) => e.x + q[0]), ys = e.points.map((q) => e.y + q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return [e.x, e.y, e.x + (e.width || 0), e.y + (e.height || 0)];
}
function slotRoom(p, t, sx) {
  const cx = t.x + t.width / 2, cy = t.y + t.height / 2;
  const tb = t.y + t.height;
  let enc = null, encEl = null;
  // Every outline the word sits in, by its real shape (not its bounding box); the smallest leads.
  const encs = p.elements.filter((e) => e.type !== 'text' && closed(e) && shapeOf(e, 0, 0, 1, 1).contains(cx, cy));
  for (const e of encs) {
    const [x0, y0, x1, y1] = extentOf(e);
    if (!enc || (x1 - x0) * (y1 - y0) < (enc[2] - enc[0]) * (enc[3] - enc[1])) { enc = [x0, y0, x1, y1]; encEl = e; }
  }
  const lead = encEl ? shapeOf(encEl, 0, 0, 1, 1) : null;
  // Outside every outline: the word's own band, across the piece and a caption's width, open below.
  if (!enc) { enc = [Math.min(0, cx - 80 / sx), t.y, Math.max(p.w, cx + 80 / sx), Infinity]; encEl = null; }
  const open = enc[3] === Infinity;
  const inside = p.elements.filter((e) => {
    if (e === t || e === encEl) return false;
    const [a, b, c, d] = extentOf(e);
    const mx = (a + c) / 2, my = (b + d) / 2;
    if (!open && !lead.contains(mx, my)) return false;
    // An outline drawn around the text too (a cylinder's body over its lid) is the shape, not content.
    return !(e.type !== 'text' && a <= t.x && c >= t.x + t.width && b <= t.y && d >= tb);
  });
  let left = enc[0], right = enc[2];
  for (const e of inside) {
    const [a, b, c, d] = extentOf(e);
    if (!(b < tb && d > t.y)) continue;                  // not at the word's height
    if (c <= cx) left = Math.max(left, c);
    else if (a >= cx) right = Math.min(right, a);
  }
  const half = Math.max(t.width / 2, Math.min(cx - left, right - cx));
  let y1 = enc[3];
  for (const e of inside) {
    const [a, b, c] = extentOf(e);
    if (b >= tb - 1 && a < cx + half && c > cx - half) y1 = Math.min(y1, b - 2);
  }
  return { half, left, right, y0: enc[1], y1, encs, alone: !open && !inside.length };
}

// A shape that encloses an area: a box, or a line whose last point returns to its first.
function closed(e) {
  if (e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond') return true;
  if (e.type !== 'line' || !e.points || e.points.length < 3) return false;
  const [a, z] = [e.points[0], e.points[e.points.length - 1]];
  const xs = e.points.map((p) => p[0]), ys = e.points.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return Math.hypot(a[0] - z[0], a[1] - z[1]) <= Math.max(2, size * 0.06);
}

function caption(text, x, y, w, size, group) {
  const fs = size || 14;
  const cw = Math.max(w, Math.min(160, measureText(String(text), fs) + 4));
  const wrapped = wrapToWidth(String(text), fs, cw);
  return { type: 'text', x: x + (w - cw) / 2, y: y + 6, text: wrapped, fontSize: fs, color: MUTED, width: cw, align: 'center', fontFamily: FONT.sans, group };
}
const textH = (t) => t.text.split('\n').length * t.fontSize * LH;

module.exports = { piece, pieceNames, catalog };
