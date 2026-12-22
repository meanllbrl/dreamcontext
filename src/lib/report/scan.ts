/**
 * A page's elements and text, read without a browser: enough of HTML for the report check's text
 * half (`check.ts`), which must also work where there is no Chromium. Not a parser of record: it
 * keeps the open-element chain through void, raw-text and unclosed tags.
 *
 * It runs on the app server's own thread, over whatever page an agent names, so its cost is in
 * step with the page's size: one pass by `indexOf`, no pattern that can rescan, no recursion, and
 * a nesting limit like a browser's.
 */
export interface ScanElement {
  tag: string;
  classes: string[];
  attrs: Record<string, string>;
  parent: ScanElement | null;
  children: ScanElement[];
  /** Its text and elements, in the order written. */
  nodes: (ScanElement | string)[];
}

/** Elements deeper than this stay flat, as in a browser (Chrome's own limit is 512). */
const MAX_DEPTH = 512;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** Text the reader never sees in the page (a `<title>` is read by its own element). */
const RAW = new Set(['script', 'style', 'template', 'noscript', 'title', 'textarea', 'iframe']);
/** `<li>a<li>b`: an opening tag that ends the same (or a sibling) element left open. */
const CLOSES: Record<string, string[]> = {
  li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], tr: ['tr', 'td', 'th'], td: ['td', 'th'], th: ['td', 'th'], option: ['option'],
};
/** What ends an open `<p>` by itself, as in a browser. */
const ENDS_P = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
/** Elements that sit inside a word (`7<b>.</b>771`); any other tag is a break between words. */
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'cite', 'code', 'em', 'i', 'kbd', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u', 'wbr']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });
}

function readAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

const element = (tag: string, attrs: Record<string, string>, parent: ScanElement | null): ScanElement =>
  ({ tag, attrs, classes: (attrs.class ?? '').split(/\s+/).filter(Boolean), parent, children: [], nodes: [] });

/** Where the tag opened before `from` ends (its `>`), stepping over quoted values; -1 = never. */
function tagEnd(html: string, from: number): number {
  for (let i = from; i < html.length; i++) {
    const c = html[i];
    if (c === '>') return i;
    if (c === '"' || c === "'") {
      const close = html.indexOf(c, i + 1);
      if (close < 0) return html.indexOf('>', i);
      i = close;
    }
  }
  return -1;
}

export function scanHtml(html: string): ScanElement {
  const root = element('#root', {}, null);
  let cur = root;
  let depth = 0;
  /** Open tags past MAX_DEPTH: each is closed by its own end tag, not by an ancestor's. */
  let flat = 0;
  const addText = (from: number, to: number): void => { if (to > from) cur.nodes.push(decodeEntities(html.slice(from, to))); };
  const up = (): void => { if (cur.parent) { cur = cur.parent; depth--; } };
  let at = 0;
  let look = 0;
  for (;;) {
    const lt = html.indexOf('<', look);
    if (lt < 0) break;
    const next = html[lt + 1] ?? '';
    const closing = next === '/';
    const name = /^[a-z][^\s>/]*/i.exec(html.slice(lt + (closing ? 2 : 1), lt + 66))?.[0].toLowerCase();
    if (next !== '!' && !name) { look = lt + 1; continue; } // a bare "<" is text
    addText(at, lt);
    if (next === '!') {
      const comment = html.startsWith('<!--', lt);
      const end = html.indexOf(comment ? '-->' : '>', lt + 2);
      at = look = end < 0 ? html.length : end + (comment ? 3 : 1);
      continue;
    }
    const tag = name as string;
    const after = lt + (closing ? 2 : 1) + tag.length;
    const end = closing ? html.indexOf('>', after) : tagEnd(html, after);
    if (end < 0) { at = html.length; break; } // cut off inside a tag: nothing more to read
    at = look = end + 1;
    if (closing) {
      if (flat) { flat--; continue; }
      let e: ScanElement | null = cur;
      let steps = 0;
      while (e && e.tag !== tag) { e = e.parent; steps++; }
      if (e?.parent) { cur = e.parent; depth -= steps + 1; }
      continue;
    }
    if (!flat && cur.tag === 'p' && ENDS_P.has(tag)) up();
    if (!flat && CLOSES[tag]?.includes(cur.tag)) {
      up();
      if (tag === 'tr' && cur.tag === 'tr') up();
    }
    const src = html.slice(after, end);
    const el = element(tag, readAttrs(src), cur);
    cur.children.push(el);
    cur.nodes.push(el);
    if (RAW.has(tag)) {
      const close = new RegExp(`</${tag}\\s*>`, 'gi');
      close.lastIndex = at;
      const m = close.exec(html);
      el.nodes.push(decodeEntities(html.slice(at, m ? m.index : html.length)));
      at = look = m ? close.lastIndex : html.length;
    } else if (!VOID.has(tag) && !src.trimEnd().endsWith('/')) {
      if (depth >= MAX_DEPTH) flat++;
      else { cur = el; depth++; }
    }
  }
  addText(at, html.length);
  return root;
}

/**
 * The elements inside `e` that pass, in the order written. `skip`: neither it nor what it holds.
 * `outer`: a match is not searched for more matches.
 */
export function findAll(e: ScanElement, test: (x: ScanElement) => boolean, o: { skip?: (x: ScanElement) => boolean; outer?: boolean } = {}): ScanElement[] {
  const out: ScanElement[] = [];
  const todo = [...e.children].reverse();
  for (let x = todo.pop(); x; x = todo.pop()) {
    if (o.skip?.(x)) continue;
    const hit = test(x);
    if (hit) out.push(x);
    if (!(hit && o.outer)) for (let i = x.children.length - 1; i >= 0; i--) todo.push(x.children[i]);
  }
  return out;
}
export const hasClass = (e: ScanElement, c: string): boolean => e.classes.includes(c);
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The text a reader gets from an element, minus every part `skip` names. */
export function textOf(e: ScanElement, skip: (x: ScanElement) => boolean = () => false): string {
  const out: string[] = [];
  const todo: (ScanElement | string)[] = [...e.nodes].reverse();
  for (let n = todo.pop(); n !== undefined; n = todo.pop()) {
    if (typeof n === 'string') { out.push(n); continue; }
    if (RAW.has(n.tag) || skip(n)) { out.push(' '); continue; }
    const gap = INLINE.has(n.tag) ? '' : ' ';
    if (gap) { out.push(gap); todo.push(gap); }
    for (let i = n.nodes.length - 1; i >= 0; i--) todo.push(n.nodes[i]);
  }
  return out.join('');
}
/** The words of a raw-text element (`<title>`), which `textOf` leaves out of its parent. */
export const rawText = (e: ScanElement): string => e.nodes.filter((n): n is string => typeof n === 'string').join('');
