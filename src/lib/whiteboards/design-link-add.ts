/**
 * `design link add` (blocker 13): wire a prototype link without rewriting the screen's HTML by
 * hand. The element is picked with a small selector and gets `data-go="<target>"` (replacing a
 * `data-go` it had). No DOM parser (no runtime deps): start tags are scanned, which is enough for
 * the masters Claude writes.
 *
 * Selector forms: `#id`, `.class`, `tag`, `tag.class`, `tag#id`, `[attr]`, `[attr=value]`
 * (`[data-x="y"]` too), any of them combined (`button.primary[type=submit]`), or `text=Kaydet`
 * (the element whose own text, up to its first child tag, is exactly that, trimmed).
 * It must match exactly one element; `nth` (1-based) picks one of several.
 */
import { parseGo } from './design-links.js';
import { WhiteboardValidationError } from './errors.js';

interface Sel { tag?: string; id?: string; classes: string[]; attrs: { name: string; value?: string }[]; text?: string }

const SIMPLE_RE = /^([a-zA-Z][a-zA-Z0-9-]*)?((?:[#.][A-Za-z0-9_-]+|\[[A-Za-z_:][A-Za-z0-9_:.-]*(?:=(?:"[^"]*"|'[^']*'|[^\]]*))?\])*)$/;

export function parseSelector(sel: string): Sel {
  const s = sel.trim();
  if (!s) throw new WhiteboardValidationError('the selector is empty');
  if (s.startsWith('text=')) {
    const text = s.slice(5).trim();
    if (!text) throw new WhiteboardValidationError('text= needs the element\'s text');
    return { classes: [], attrs: [], text };
  }
  const m = SIMPLE_RE.exec(s);
  if (!m) throw new WhiteboardValidationError(`selector '${s.slice(0, 60)}' is not one the link verb reads: #id, .class, tag, [attr=value], combined, or text=<its text>`);
  const out: Sel = { classes: [], attrs: [], ...(m[1] ? { tag: m[1].toLowerCase() } : {}) };
  const parts = m[2].match(/[#.][A-Za-z0-9_-]+|\[[^\]]*\]/g) ?? [];
  for (const p of parts) {
    if (p[0] === '#') out.id = p.slice(1);
    else if (p[0] === '.') out.classes.push(p.slice(1));
    else {
      const body = p.slice(1, -1);
      const eq = body.indexOf('=');
      if (eq < 0) out.attrs.push({ name: body.toLowerCase() });
      else out.attrs.push({ name: body.slice(0, eq).toLowerCase(), value: body.slice(eq + 1).replace(/^["']|["']$/g, '') });
    }
  }
  return out;
}

const TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

interface StartTag { start: number; end: number; tag: string; attrs: Map<string, string>; attrText: string }

function startTags(html: string): StartTag[] {
  const out: StartTag[] = [];
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(html))) {
    const attrs = new Map<string, string>();
    ATTR_RE.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR_RE.exec(m[2]))) attrs.set(a[1].toLowerCase(), a[2] ?? a[3] ?? a[4] ?? '');
    out.push({ start: m.index, end: m.index + m[0].length, tag: m[1].toLowerCase(), attrs, attrText: m[2] });
  }
  return out;
}

function matches(t: StartTag, sel: Sel, html: string): boolean {
  if (t.tag === 'script' || t.tag === 'style') return false;
  if (sel.text !== undefined) {
    const next = html.indexOf('<', t.end);
    const own = html.slice(t.end, next < 0 ? html.length : next).replace(/\s+/g, ' ').trim();
    return own === sel.text;
  }
  if (sel.tag && t.tag !== sel.tag) return false;
  if (sel.id !== undefined && t.attrs.get('id') !== sel.id) return false;
  if (sel.classes.length) {
    const cls = new Set((t.attrs.get('class') ?? '').split(/\s+/).filter(Boolean));
    if (!sel.classes.every((c) => cls.has(c))) return false;
  }
  for (const a of sel.attrs) {
    if (!t.attrs.has(a.name)) return false;
    if (a.value !== undefined && t.attrs.get(a.name) !== a.value) return false;
  }
  return true;
}

const escAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The HTML with the one matched element linked to `target`; `before` is the `data-go` it had. */
export function addLink(html: string, selector: string, target: string, nth?: number, opts: { prop?: boolean } = {}): { html: string; before: string | null; tag: string } {
  // A per-variant link (studio-yapi C4) writes the prop it reads, `{{go-<item>}}`, never a target.
  if (opts.prop ? !/^\{\{go-[a-z0-9][a-z0-9-]{0,35}\}\}$/.test(target) : parseGo(target) === null) throw new WhiteboardValidationError(`'${target}' is not a link target: <screen>, <screen>:<variant>, <flow>/<screen> or back`);
  const sel = parseSelector(selector);
  const hits = startTags(html).filter((t) => matches(t, sel, html));
  if (!hits.length) throw new WhiteboardValidationError(`no element matches '${selector}' on this screen`);
  let hit: StartTag;
  if (nth !== undefined) {
    if (!Number.isInteger(nth) || nth < 1 || nth > hits.length) throw new WhiteboardValidationError(`--nth is 1-${hits.length} ('${selector}' matches ${hits.length})`);
    hit = hits[nth - 1];
  } else if (hits.length > 1) {
    throw new WhiteboardValidationError(`'${selector}' matches ${hits.length} elements (${hits.slice(0, 5).map((h) => `<${h.tag}${h.attrs.get('class') ? `.${h.attrs.get('class')!.split(/\s+/)[0]}` : ''}>`).join(', ')}); make it narrower or pick one with --nth`);
  } else hit = hits[0];
  const before = hit.attrs.has('data-go') ? hit.attrs.get('data-go')! : null;
  const raw = html.slice(hit.start, hit.end);
  const stripped = raw.replace(/\s+data-go\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/i, '');
  const closeAt = stripped.endsWith('/>') ? stripped.length - 2 : stripped.length - 1;
  const linked = `${stripped.slice(0, closeAt).replace(/\s+$/, '')} data-go="${escAttr(target)}"${stripped.slice(closeAt)}`;
  return { html: html.slice(0, hit.start) + linked + html.slice(hit.end), before, tag: hit.tag };
}
