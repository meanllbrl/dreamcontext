/**
 * `design merge --auto-props` (tasarim-toplu-isler): fold masters whose HTML skeletons differ into
 * the one that stays. Both sources are read as real trees (a small tolerant parser that keeps every
 * node's source range), siblings are aligned (Myers diff on the element keys, then same-tag pairing
 * inside each gap), and the differences become props of the kept master:
 *  - a text that differs -> a text prop (default: the kept text);
 *  - an attribute that differs (or a class/style only on one side) -> an attribute prop;
 *  - a part only one side has -> a visibility prop on that part (`display:none` / ``), the other
 *    side's part copied in hidden.
 * Each folded master gets a variant that sets those props, so every use of it draws the same as
 * before; a fold that would not (checked by expanding both and comparing the visible tree) is not
 * made. A master that cannot be folded is skipped with the reason, line by line.
 *
 * Work is linear in the two trees (one alignment per sibling list), never pairwise over the file.
 */

import { diffArrays } from 'diff';
import {
  MASTER_NAME_RE,
  MAX_PROPS,
  MAX_PROP_VALUE,
  MAX_VARIANTS,
  PROP_KEY_RE,
  decodeEntities,
  designFieldsProblem,
  expandUse,
  useRefsOf,
  type BoardDesign,
  type DesignMaster,
  type MasterEntry,
} from './design.js';
import { suffixKind } from './design-duplicates.js';
import { cssSeesChange, type ChangedPart } from './design-css-reach.js';

// ─── a tolerant HTML tree with source ranges ───────────────────────────────

export interface HAttr { name: string; value: string | null; start: number; end: number }
export interface HElement {
  type: 'el';
  tag: string;
  attrs: HAttr[];
  start: number;
  /** Index just past the start tag's `>`. */
  openEnd: number;
  /** Index just past the end tag (or the start tag, for a void or self-closed one). */
  end: number;
  selfClose: boolean;
  children: HNode[];
  /** For style/script/textarea/title: the raw text inside. */
  raw?: string;
}
export interface HText { type: 'text'; text: string; start: number; end: number }
export interface HComment { type: 'comment'; start: number; end: number }
export type HNode = HElement | HText | HComment;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['style', 'script', 'textarea', 'title']);
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

export class HtmlTreeError extends Error {}

function tagEndAt(s: string, from: number): number {
  let q: string | null = null;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '>') return i;
  }
  return -1;
}

/**
 * Parse HTML into a tree with source ranges. Strict where a guess would be wrong: a stray or
 * mismatched end tag, or an element left open, throws {@link HtmlTreeError}.
 */
export function parseHtmlTree(src: string): HNode[] {
  const root: HElement = { type: 'el', tag: '#root', attrs: [], start: 0, openEnd: 0, end: src.length, selfClose: false, children: [] };
  const stack: HElement[] = [root];
  let i = 0;
  let textStart = 0;
  const flush = (to: number) => {
    if (to > textStart) stack[stack.length - 1].children.push({ type: 'text', text: src.slice(textStart, to), start: textStart, end: to });
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      const close = src.indexOf('-->', lt + 4);
      const end = close < 0 ? src.length : close + 3;
      flush(lt);
      stack[stack.length - 1].children.push({ type: 'comment', start: lt, end });
      i = textStart = end;
      continue;
    }
    if (src[lt + 1] === '!' || src[lt + 1] === '?') {
      const gt = src.indexOf('>', lt);
      const end = gt < 0 ? src.length : gt + 1;
      flush(lt);
      stack[stack.length - 1].children.push({ type: 'comment', start: lt, end });
      i = textStart = end;
      continue;
    }
    if (src[lt + 1] === '/') {
      const m = /^<\/([A-Za-z][^\s>/]*)\s*>/.exec(src.slice(lt, lt + 80));
      if (!m) { i = lt + 1; continue; }
      const tag = m[1].toLowerCase();
      flush(lt);
      const top = stack[stack.length - 1];
      if (top.tag !== tag) throw new HtmlTreeError(`</${tag}> at ${lt} closes <${top.tag === '#root' ? 'nothing' : top.tag}>`);
      top.end = lt + m[0].length;
      stack.pop();
      i = textStart = top.end;
      continue;
    }
    const nm = /^<([A-Za-z][^\s>/]*)/.exec(src.slice(lt, lt + 80));
    if (!nm) { i = lt + 1; continue; }
    const gt = tagEndAt(src, lt + nm[0].length);
    if (gt < 0) throw new HtmlTreeError(`<${nm[1]}> at ${lt} is never closed with '>'`);
    flush(lt);
    const tag = nm[1].toLowerCase();
    const headStart = lt + nm[0].length;
    let head = src.slice(headStart, gt);
    const selfClose = /\/\s*$/.test(head);
    if (selfClose) head = head.replace(/\/\s*$/, '');
    const attrs: HAttr[] = [];
    ATTR_RE.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = ATTR_RE.exec(head))) {
      const value = am[2] ?? am[3] ?? am[4];
      attrs.push({ name: am[1].toLowerCase(), value: value === undefined ? null : value, start: headStart + am.index, end: headStart + am.index + am[0].length });
    }
    const el: HElement = { type: 'el', tag, attrs, start: lt, openEnd: gt + 1, end: gt + 1, selfClose, children: [] };
    stack[stack.length - 1].children.push(el);
    i = textStart = gt + 1;
    if (selfClose || VOID.has(tag)) continue;
    if (RAW.has(tag)) {
      const close = src.toLowerCase().indexOf(`</${tag}`, gt + 1);
      if (close < 0) throw new HtmlTreeError(`<${tag}> at ${lt} is never closed`);
      const cgt = src.indexOf('>', close);
      el.raw = src.slice(gt + 1, close);
      el.end = cgt < 0 ? src.length : cgt + 1;
      i = textStart = el.end;
      continue;
    }
    stack.push(el);
  }
  flush(src.length);
  if (stack.length > 1) throw new HtmlTreeError(`<${stack[stack.length - 1].tag}> at ${stack[stack.length - 1].start} is never closed`);
  return root.children;
}

// ─── the visible tree (what a browser would draw), for the equality check ──

const STYLE_SPLIT = /;(?![^(]*\))/;

function cleanStyle(v: string): string {
  return v.split(STYLE_SPLIT).map((d) => d.trim().replace(/\s*:\s*/, ':')).filter(Boolean).join(';');
}

/**
 * True when an inline style hides the element: the `display` that wins is `none` (the last one,
 * unless an earlier one is `!important` and the later is not).
 */
function hiddenByStyle(v: string | null): boolean {
  if (v === null) return false;
  let win: { none: boolean; important: boolean } | null = null;
  for (const decl of v.split(STYLE_SPLIT)) {
    const m = /^\s*display\s*:\s*(.*?)\s*(!\s*important)?\s*$/i.exec(decl);
    if (!m) continue;
    const important = m[2] !== undefined;
    if (!win || important || !win.important) win = { none: m[1].toLowerCase() === 'none', important };
  }
  return win?.none ?? false;
}

/** Parents whose own edge whitespace never draws (block boxes and controls that start a line). */
const BLOCK_TAGS = new Set([
  'html', 'body', 'div', 'p', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'main',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead',
  'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'form', 'fieldset', 'legend', 'figure',
  'figcaption', 'blockquote', 'details', 'summary', 'hr', 'button', 'select', 'option', 'svg',
  'dc-use', 'dc-slot', 'template',
]);

/**
 * A canonical text of what `html` draws: hidden parts, comments, whitespace-only text and the
 * card's own bookkeeping attributes (`data-dc-use`, `data-dc-path`, `data-dc-lib`) left out,
 * whitespace collapsed, empty class/style dropped, styles normalized. Two expansions that print
 * the same here draw the same thing.
 */
export function visibleTree(html: string): string {
  const out: string[] = [];
  const walk = (nodes: HNode[], parent: string | null) => {
    // What draws, in order: visible elements and runs of text. Text next to text (also across a
    // hidden part or a comment) is one run, collapsed as the browser collapses it; a run that is
    // only a space between two parts is kept (between inline parts it is a drawn space). The
    // whitespace at the start and end of the master or a block parent is not drawn; inside an
    // inline parent (`<span> incl</span>` after a word) it is, so it stays as one space.
    const trimEdges = parent === null || BLOCK_TAGS.has(parent);
    const seq: (HElement | string)[] = [];
    for (const n of nodes) {
      if (n.type === 'comment') continue;
      if (n.type === 'text') {
        const t = decodeEntities(n.text);
        if (typeof seq[seq.length - 1] === 'string') seq[seq.length - 1] += t; else seq.push(t);
        continue;
      }
      const style = n.attrs.find((a) => a.name === 'style');
      if (hiddenByStyle(style ? decodeEntities(style.value ?? '') : null)) continue;
      seq.push(n);
    }
    seq.forEach((n, i) => {
      if (typeof n === 'string') {
        let t = n.replace(/\s+/g, ' ');
        if (trimEdges && i === 0) t = t.trimStart();
        if (trimEdges && i === seq.length - 1) t = t.trimEnd();
        if (t) out.push(`#${t}`);
        return;
      }
      const attrs = n.attrs
        .filter((a) => !['data-dc-use', 'data-dc-path', 'data-dc-lib'].includes(a.name))
        .map((a) => {
          const v = a.value === null ? '' : decodeEntities(a.value);
          if (a.name === 'style') return [a.name, cleanStyle(v)] as const;
          if (a.name === 'class') return [a.name, v.split(/\s+/).filter(Boolean).join(' ')] as const;
          return [a.name, v.replace(/\s+/g, ' ').trim()] as const;
        })
        .filter(([k, v]) => !((k === 'style' || k === 'class') && v === ''))
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      out.push(`<${n.tag}${attrs.map(([k, v]) => ` ${k}=${JSON.stringify(v)}`).join('')}>`);
      if (n.raw !== undefined) out.push(`raw:${n.raw.replace(/\s+/g, ' ').trim()}`);
      walk(n.children, n.tag);
      out.push(`</${n.tag}>`);
    });
  };
  walk(parseHtmlTree(html), null);
  return out.join('\n');
}

// ─── the fold ──────────────────────────────────────────────────────────────

export interface FoldSkip { drop: string; reason: string }

export interface FoldResult {
  /** The kept master as it becomes (new props and variants). */
  master: DesignMaster;
  html: string;
  /** The masters folded in, in request order. */
  folded: string[];
  skipped: FoldSkip[];
  /** `drop` / `drop/variant` -> the kept master's variant ('' = its defaults). */
  map: Record<string, string>;
  /** Props added to the kept master. */
  added: string[];
  /** The variant each folded master became (absent = it draws as the kept master's defaults). */
  variants: Record<string, string>;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_-]{0,39})\s*\}\}/g;
const ONLY_PLACEHOLDER = /^\s*\{\{\s*([A-Za-z][A-Za-z0-9_-]{0,39})\s*\}\}\s*$/;
const HIDE = 'display:none';

class Skip extends Error {}

function placeholders(s: string): string[] {
  return [...s.matchAll(PLACEHOLDER)].map((m) => m[1]);
}

/** The text of every `<style>` block of `nodes`, whitespace folded (the page's CSS of that master). */
function cssOf(nodes: HNode[]): string {
  const out: string[] = [];
  const walk = (list: HNode[]) => {
    for (const n of list) {
      if (n.type !== 'el') continue;
      if (n.tag === 'style') out.push(n.raw ?? '');
      else walk(n.children);
    }
  };
  walk(nodes);
  return out.join('\n').replace(/\s+/g, ' ').trim();
}

function attrOf(el: HElement, name: string): HAttr | undefined {
  return el.attrs.find((a) => a.name === name);
}

function attrValue(el: HElement, name: string): string | null {
  const a = attrOf(el, name);
  return a ? decodeEntities(a.value ?? '') : null;
}

/** The siblings that take part in alignment: elements (not style/script) and non-blank text. */
function alignable(nodes: HNode[]): (HElement | HText)[] {
  return nodes.filter((n): n is HElement | HText => (n.type === 'text' ? n.text.trim() !== '' : n.type === 'el' && n.tag !== 'style' && n.tag !== 'script'));
}

function tagKey(n: HElement | HText): string {
  if (n.type === 'text') return '#text';
  if (n.tag !== 'dc-use') return n.tag;
  // A nested master's variant and state are never props: a differing one is a different part
  // (the kept one hidden, the dropped one inserted), never a pair.
  const state = (attrValue(n, 'state') ?? '').split(/[\s,]+/).filter(Boolean).sort().join(' ');
  return `dc-use|${attrValue(n, 'master') ?? ''}|${attrValue(n, 'variant') ?? ''}|${state}`;
}

function fullKey(n: HElement | HText): string {
  if (n.type === 'text') return '#text';
  return `${tagKey(n)}|${(attrValue(n, 'class') ?? '').split(/\s+/).filter(Boolean).join(' ')}`;
}

function contains(src: string, n: HNode, needle: RegExp): boolean {
  return needle.test(src.slice(n.start, n.end));
}

/** A readable prop-name base for an element: its first class, else its tag. */
function baseOf(el: HElement | null): string {
  if (!el || el.tag === '#root') return 'part';
  const cls = (attrValue(el, 'class') ?? '').split(/\s+/).find(Boolean);
  const raw = el.tag === 'dc-use' ? (attrValue(el, 'master') ?? 'use') : cls ?? el.tag;
  return raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z]+/, '').replace(/-+$/, '') || 'part';
}

interface TextSlot { kind: 'text'; node: HText; name: string; def: string }
interface AttrSlot { kind: 'attr'; el: HElement; attr: string; name: string; def: string; missing: boolean }
interface ShowSlot { kind: 'show'; el: HElement; name: string }
interface Insert { kind: 'insert'; pos: number; source: string; text: boolean; name: string; order: number }

/** The fold state shared by every drop (props keyed by the KEPT source's places). */
interface State {
  src: string;
  tree: HNode[];
  keep: DesignMaster;
  texts: Map<number, TextSlot>;
  attrs: Map<string, AttrSlot>;
  shows: Map<number, ShowSlot>;
  inserts: Map<string, Insert>;
  props: Record<string, string>;
  taken: Set<string>;
  added: string[];
  /** How often each prop is read in the kept source. */
  reads: Map<string, number>;
}

/** One drop's edits before they are committed (a skip throws them away). */
interface Draft {
  values: Record<string, string>;
  texts: Map<number, TextSlot>;
  attrs: Map<string, AttrSlot>;
  shows: Map<number, ShowSlot>;
  inserts: Map<string, Insert>;
  newProps: Record<string, string>;
  taken: Set<string>;
  structural: boolean;
  /** Every element only one side has (kept hidden, dropped inserted), for the CSS check. */
  changed: ChangedPart[];
  /** A part is hidden or inserted at the master's top level (beside its other top parts). */
  top: boolean;
}

function propName(st: State, d: Draft, base: string): string {
  const b = base.slice(0, 34);
  for (let n = 1; ; n++) {
    const name = n === 1 ? b : `${b}-${n}`;
    if (!st.taken.has(name) && !d.taken.has(name) && PROP_KEY_RE.test(name)) { d.taken.add(name); return name; }
  }
}

function setValue(d: Draft, name: string, value: string): void {
  if (value.length > MAX_PROP_VALUE) throw new Skip(`a value for '${name}' is over ${MAX_PROP_VALUE} characters`);
  d.values[name] = value;
}

/** A kept element's show prop from an earlier fold: a `{{show-…}}` ending its style, default hidden or shown. */
function keptShowProp(st: State, el: HElement): { prop: string; hidden: boolean } | null {
  const style = attrValue(el, 'style');
  if (style === null) return null;
  const m = /\{\{\s*(show-[A-Za-z0-9_-]{0,34})\s*\}\}\s*;?\s*$/.exec(style);
  if (!m || (st.props[m[1]] !== HIDE && st.props[m[1]] !== '')) return null;
  return { prop: m[1], hidden: st.props[m[1]] === HIDE };
}

function stripShow(style: string, prop: string | null): string {
  if (!prop) return style;
  return style.replace(new RegExp(`;?\\s*\\{\\{\\s*${prop}\\s*\\}\\}\\s*;?\\s*$`), '');
}

/** A keep text that is one placeholder, read only there: the drop's value goes straight into it. */
function soleProp(st: State, text: string): string | null {
  const m = ONLY_PLACEHOLDER.exec(text);
  return m && (st.reads.get(m[1]) ?? 0) === 1 ? m[1] : null;
}

function compareText(st: State, d: Draft, keep: HText, drop: HText, parent: HElement | null): void {
  const k = decodeEntities(keep.text);
  const v = decodeEntities(drop.text);
  if (k.replace(/\s+/g, ' ').trim() === v.replace(/\s+/g, ' ').trim()) return;
  const sole = soleProp(st, keep.text);
  if (sole && !placeholders(v).length) { setValue(d, sole, v.trim()); return; }
  if (placeholders(k).length || placeholders(v).length) throw new Skip(`the text '${short(k)}' / '${short(v)}' differs and reads a prop on one side`);
  const slot = st.texts.get(keep.start) ?? d.texts.get(keep.start) ?? { kind: 'text' as const, node: keep, name: '', def: k };
  if (!slot.name) { slot.name = propName(st, d, `${baseOf(parent)}-text`); d.texts.set(keep.start, slot); }
  setValue(d, slot.name, v);
}

function short(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 40 ? `${t.slice(0, 37)}...` : t;
}

function compareAttrs(st: State, d: Draft, keep: HElement, drop: HElement): void {
  const names = new Set([...keep.attrs.map((a) => a.name), ...drop.attrs.map((a) => a.name)]);
  const kept = keptShowProp(st, keep);
  const show = kept?.prop ?? null;
  if (kept?.hidden) setValue(d, kept.prop, '');
  for (const name of names) {
    if (keep.tag === 'dc-use' && name === 'master') continue;
    let k = attrValue(keep, name);
    const v = attrValue(drop, name);
    if (name === 'style' && k !== null) k = stripShow(k, show);
    const same = name === 'style' ? cleanStyle(k ?? '') === cleanStyle(v ?? '')
      : name === 'class' ? (k ?? '').split(/\s+/).filter(Boolean).join(' ') === (v ?? '').split(/\s+/).filter(Boolean).join(' ')
        : k === v;
    if (same) continue;
    const where = `<${keep.tag}${keep.tag === 'dc-use' ? ` master="${attrValue(keep, 'master')}"` : ''}>`;
    if (keep.tag === 'dc-use' && (name === 'variant' || name === 'state')) throw new Skip(`${where} uses ${name} '${k ?? ''}' on one side and '${v ?? ''}' on the other (a nested master's ${name} is never a prop)`);
    if ((k === null || v === null) && name !== 'class' && name !== 'style') throw new Skip(`${where} has ${name}${k === null ? '' : `="${short(k)}"`} on one side only (only class and style may be missing)`);
    const sole = k !== null && name !== 'style' ? soleProp(st, k) : null;
    if (sole && v !== null && !placeholders(v).length) { setValue(d, sole, v); continue; }
    if (placeholders(k ?? '').length || placeholders(v ?? '').length) throw new Skip(`${where} ${name} differs ('${short(k ?? '')}' / '${short(v ?? '')}') and reads a prop on one side`);
    const key = `${keep.start}:${name}`;
    const slot = st.attrs.get(key) ?? d.attrs.get(key) ?? { kind: 'attr' as const, el: keep, attr: name, name: '', def: k ?? '', missing: k === null };
    if (!slot.name) { slot.name = propName(st, d, `${baseOf(keep)}-${name}`); d.attrs.set(key, slot); }
    setValue(d, slot.name, v ?? '');
  }
}

/** Hide a kept part in this drop (it has no such part). */
function hideKept(st: State, d: Draft, n: HElement | HText, parent: HElement | null): void {
  if (n.type === 'text') {
    const k = decodeEntities(n.text);
    const sole = soleProp(st, n.text);
    if (sole) { setValue(d, sole, ''); return; }
    if (placeholders(k).length) throw new Skip(`the text '${short(k)}' is only on the kept side and reads a prop`);
    const slot = st.texts.get(n.start) ?? d.texts.get(n.start) ?? { kind: 'text' as const, node: n, name: '', def: k };
    if (!slot.name) { slot.name = propName(st, d, `${baseOf(parent)}-text`); d.texts.set(n.start, slot); }
    setValue(d, slot.name, '');
    return;
  }
  if (contains(st.src, n, /<dc-slot\b/i)) throw new Skip(`a <dc-slot> is only on the kept side`);
  const existing = keptShowProp(st, n);
  if (existing) { if (!existing.hidden) setValue(d, existing.prop, HIDE); return; }
  const slot = st.shows.get(n.start) ?? d.shows.get(n.start) ?? { kind: 'show' as const, el: n, name: '' };
  if (!slot.name) { slot.name = propName(st, d, `show-${baseOf(n)}`); d.shows.set(n.start, slot); }
  setValue(d, slot.name, HIDE);
  d.structural = true;
  d.changed.push({ el: n, parent });
  if (parent === null) d.top = true;
}

/** Copy a drop-only part into the kept source at `pos`, hidden unless this drop's variant shows it. */
function insertDrop(st: State, d: Draft, dropSrc: string, n: HElement | HText, pos: number, parent: HElement | null): void {
  if (n.type === 'text') {
    const v = decodeEntities(n.text);
    if (placeholders(v).length) throw new Skip(`the text '${short(v)}' is only on the folded side and reads a prop`);
    const key = `${pos}|#text|${v.trim()}`;
    const ins = st.inserts.get(key) ?? d.inserts.get(key) ?? { kind: 'insert' as const, pos, source: '', text: true, name: '', order: st.inserts.size + d.inserts.size };
    if (!ins.name) { ins.name = propName(st, d, `${baseOf(parent)}-text`); d.inserts.set(key, ins); }
    // Its edge whitespace stays (collapsed): it separates the text from its inline neighbours.
    setValue(d, ins.name, v.replace(/\s+/g, ' '));
    return;
  }
  const source = dropSrc.slice(n.start, n.end);
  if (/<dc-slot\b/i.test(source)) throw new Skip('a <dc-slot> is only on the folded side');
  // The whitespace before it in the drop comes along (between inline parts it is a drawn space);
  // where the kept side then draws an extra space, the draw check skips the drop.
  let ws = n.start;
  while (ws > 0 && /\s/.test(dropSrc[ws - 1])) ws--;
  const lead = dropSrc.slice(ws, n.start);
  const key = `${pos}|${lead}${source}`;
  const ins = st.inserts.get(key) ?? d.inserts.get(key) ?? { kind: 'insert' as const, pos, source, text: false, name: '', order: st.inserts.size + d.inserts.size };
  if (!ins.name) {
    ins.name = propName(st, d, `show-${baseOf(n)}`);
    ins.source = lead + withStyleProp(source, n, ins.name);
    d.inserts.set(key, ins);
  }
  setValue(d, ins.name, '');
  d.structural = true;
  d.changed.push({ el: n, parent });
  if (parent === null) d.top = true;
}

/** `source` (an element's whole text) with `{{prop}}` added at the end of its start tag's style. */
function withStyleProp(source: string, el: HElement, prop: string): string {
  const off = el.start;
  const head = rebuildStart(source.slice(0, el.openEnd - off), el, off, { show: prop, attrs: new Map(), add: [] });
  return head + source.slice(el.openEnd - off);
}

/**
 * A start tag rebuilt: each attribute with a prop becomes `name="{{p}}"`, a show prop is added to
 * the end of the style (or as the style), missing class/style props are appended.
 */
function rebuildStart(tagText: string, el: HElement, off: number, edit: { show?: string; attrs: Map<string, string>; add: [string, string][] }): string {
  const parts: string[] = [`<${tagText.slice(1).match(/^[^\s>/]*/)![0]}`];
  let styled = false;
  for (const a of el.attrs) {
    const prop = edit.attrs.get(a.name);
    let text = prop ? `${a.name}="{{${prop}}}"` : tagText.slice(a.start - off, a.end - off);
    if (a.name === 'style' && edit.show) {
      const base = prop ? `{{${prop}}}` : (a.value ?? '');
      const sep = base.trim() === '' || /;\s*$/.test(base) ? '' : ';';
      const q = !prop && a.value !== null && tagText.slice(a.start - off, a.end - off).trimEnd().endsWith("'") ? "'" : '"';
      text = `style=${q}${base}${sep}{{${edit.show}}}${q}`;
      styled = true;
    }
    parts.push(text);
  }
  for (const [name, prop] of edit.add) {
    if (name === 'style' && edit.show) { parts.push(`style="{{${prop}}};{{${edit.show}}}"`); styled = true; continue; }
    parts.push(`${name}="{{${prop}}}"`);
  }
  if (edit.show && !styled) parts.push(`style="{{${edit.show}}}"`);
  return `${parts.join(' ')}${el.selfClose ? ' />' : '>'}`;
}

/** Align two sibling lists and fold each pair; `parent` is the kept parent (null = the top). */
function alignChildren(st: State, d: Draft, dropSrc: string, keepNodes: HNode[], dropNodes: HNode[], parent: HElement | null, parentOpen: number): void {
  const K = alignable(keepNodes);
  const D = alignable(dropNodes);
  const parts = diffArrays(K.map(fullKey), D.map(fullKey));
  let ki = 0;
  let di = 0;
  // The kept source position after the last kept node matched so far (where a drop-only part goes).
  let anchor = parentOpen;
  const pairs: [HElement | HText, HElement | HText][] = [];
  const handleGap = (gk: (HElement | HText)[], gd: (HElement | HText)[]) => {
    // Pair same-tag parts in order inside the gap; the rest are one-sided.
    const used = new Set<number>();
    const pairOf = new Map<number, number>();
    let from = 0;
    gd.forEach((dn, j) => {
      for (let i = from; i < gk.length; i++) {
        if (!used.has(i) && tagKey(gk[i]) === tagKey(dn)) { used.add(i); pairOf.set(j, i); from = i + 1; return; }
      }
    });
    gk.forEach((kn, i) => { if (!used.has(i)) hideKept(st, d, kn, parent); });
    gd.forEach((dn, j) => {
      const i = pairOf.get(j);
      if (i !== undefined) { pairs.push([gk[i], dn]); anchor = gk[i].end; return; }
      insertDrop(st, d, dropSrc, dn, anchor, parent);
    });
    if (gk.length) anchor = Math.max(anchor, gk[gk.length - 1].end);
  };
  let gapK: (HElement | HText)[] = [];
  let gapD: (HElement | HText)[] = [];
  for (const p of parts) {
    const n = p.count ?? p.value.length;
    if (p.removed) { gapK.push(...K.slice(ki, ki + n)); ki += n; continue; }
    if (p.added) { gapD.push(...D.slice(di, di + n)); di += n; continue; }
    if (gapK.length || gapD.length) { handleGap(gapK, gapD); gapK = []; gapD = []; }
    for (let j = 0; j < n; j++) { pairs.push([K[ki + j], D[di + j]]); anchor = K[ki + j].end; }
    ki += n;
    di += n;
  }
  if (gapK.length || gapD.length) handleGap(gapK, gapD);
  for (const [kn, dn] of pairs) {
    if (kn.type === 'text' && dn.type === 'text') { compareText(st, d, kn, dn, parent); continue; }
    if (kn.type !== 'el' || dn.type !== 'el') continue;
    compareAttrs(st, d, kn, dn);
    if (kn.raw !== undefined || dn.raw !== undefined) {
      if ((kn.raw ?? '').replace(/\s+/g, ' ').trim() !== (dn.raw ?? '').replace(/\s+/g, ' ').trim()) throw new Skip(`the text inside <${kn.tag}> differs`);
      continue;
    }
    alignChildren(st, d, dropSrc, kn.children, dn.children, kn, kn.openEnd);
  }
}

/** The kept source with every committed slot and insert written in. */
function emit(st: State): string {
  type Edit = { start: number; end: number; text: string; order: number };
  const edits: Edit[] = [];
  const byEl = new Map<HElement, { show?: string; attrs: Map<string, string>; add: [string, string][] }>();
  const elEdit = (el: HElement) => {
    let e = byEl.get(el);
    if (!e) { e = { attrs: new Map(), add: [] }; byEl.set(el, e); }
    return e;
  };
  for (const s of st.texts.values()) edits.push({ start: s.node.start, end: s.node.end, text: `{{${s.name}}}`, order: 1 });
  for (const s of st.attrs.values()) {
    const e = elEdit(s.el);
    if (s.missing) e.add.push([s.attr, s.name]); else e.attrs.set(s.attr, s.name);
  }
  for (const s of st.shows.values()) elEdit(s.el).show = s.name;
  for (const [el, e] of byEl) edits.push({ start: el.start, end: el.openEnd, text: rebuildStart(st.src.slice(el.start, el.openEnd), el, el.start, e), order: 1 });
  for (const ins of st.inserts.values()) edits.push({ start: ins.pos, end: ins.pos, text: ins.text ? `{{${ins.name}}}` : ins.source, order: 0.5 + ins.order / 1e6 });
  // Zero-width inserts at a position go before a replacement starting there, in commit order.
  edits.sort((a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start) || a.order - b.order);
  let out = '';
  let at = 0;
  for (const e of edits) {
    if (e.start < at) throw new Error('auto-props: overlapping edits');
    out += st.src.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + st.src.slice(at);
}

function variantName(keepName: string, dropName: string, existing: Record<string, unknown>, taken: Set<string>): string {
  const k = keepName.split('-');
  const dparts = dropName.split('-');
  let i = 0;
  while (i < k.length && i < dparts.length && k[i] === dparts[i]) i++;
  const core = dparts.slice(i).filter((t) => suffixKind(t) === null).join('-');
  const base = (core && MASTER_NAME_RE.test(core) ? core : dropName).slice(0, 56);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!(name in existing) && !taken.has(name)) return name;
  }
}

/**
 * Fold `drops` into `keep` (all masters of `design`, the home board). Pure: reads only. Each
 * drop is folded or skipped with its reason; a drop whose fold would draw differently (checked
 * by expanding it before and after) is skipped too.
 */
export function foldMasters(design: BoardDesign, keepName: string, dropNames: readonly string[], outerCss = ''): FoldResult {
  const keepEntry = design.masters.get(keepName);
  if (!keepEntry) throw new Error(`no master '${keepName}'`);
  let candidates = dropNames.filter((n) => design.masters.has(n) && n !== keepName);
  const skipped: FoldSkip[] = dropNames.filter((n) => !design.masters.has(n)).map((n) => ({ drop: n, reason: 'no such master on this board' }));
  const css = `${pageCssOf(design)}\n${outerCss}`;
  for (let round = 0; ; round++) {
    const r = foldOnce(design, keepEntry, candidates, css);
    const bad = round > dropNames.length ? [] : checkDraws(design, keepEntry, r, css);
    if (!bad.length) return { ...r, skipped: [...skipped, ...r.skipped] };
    for (const b of bad) skipped.push(b);
    candidates = candidates.filter((c) => !bad.some((b) => b.drop === c));
  }
}

const STYLE_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/**
 * Every CSS a page of this board can draw around a use of one of its masters: the board's shared
 * sheet, every master's own <style> (one page holds them all, unscoped) and each library's sheet
 * and masters' <style>. The guards that read sibling order or !important display read all of it.
 */
export function pageCssOf(design: BoardDesign): string {
  const out: string[] = [];
  const add = (d: BoardDesign) => {
    out.push(d.css);
    for (const e of d.masters.values()) for (const m of e.html.matchAll(STYLE_RE)) out.push(m[1]);
  };
  add(design);
  for (const L of design.libraries.values()) if (L.state === 'ok') add(L.design);
  return out.join('\n');
}

/**
 * One fold without the draw check (exported for diagnosis). `pageCss`: every CSS drawn around the
 * kept master's uses (default: this board's, `pageCssOf`); boards using this one as a library add theirs.
 */
export function foldOnce(design: BoardDesign, keepEntry: MasterEntry, dropNames: readonly string[], outerPageCss: string = pageCssOf(design)): FoldResult {
  const keep = keepEntry.master;
  const skipped: FoldSkip[] = [];
  let tree: HNode[];
  try { tree = parseHtmlTree(keepEntry.html); } catch (err) {
    return { master: keep, html: keepEntry.html, folded: [], map: {}, added: [], variants: {}, skipped: dropNames.map((drop) => ({ drop, reason: `the kept master '${keep.name}' does not parse as a tree: ${(err as Error).message}` })) };
  }
  const reads = new Map<string, number>();
  for (const p of placeholders(keepEntry.html)) reads.set(p, (reads.get(p) ?? 0) + 1);
  const st: State = {
    src: keepEntry.html, tree, keep, texts: new Map(), attrs: new Map(), shows: new Map(), inserts: new Map(),
    props: { ...(keep.props ?? {}) }, taken: new Set(), added: [], reads,
  };
  const allDrops = new Set(dropNames);
  for (const n of [keep.name, ...dropNames]) {
    const e = design.masters.get(n);
    if (!e) continue;
    for (const p of placeholders(e.html)) st.taken.add(p);
    for (const p of Object.keys(e.master.props ?? {})) st.taken.add(p);
    for (const v of Object.values(e.master.variants ?? {})) for (const p of Object.keys(v)) st.taken.add(p);
  }
  const keepCss = cssOf(tree);
  const keepScripts = scriptsOf(tree);
  // A guard that reads sibling order or !important display reads every CSS drawn around a use.
  const pageCss = `${keepCss}\n${outerPageCss}`;
  const loneUse = (nodes: HNode[]) => { const top = alignable(nodes); return top.length === 1 && top[0].type === 'el' && top[0].tag === 'dc-use'; };
  const variants: Record<string, Record<string, string>> = { ...(keep.variants ?? {}) };
  const states = new Set(keep.states ?? []);
  const map: Record<string, string> = {};
  const made: Record<string, string> = {};
  const folded: string[] = [];
  const takenVariants = new Set<string>();
  for (const dropName of dropNames) {
    const drop = design.masters.get(dropName)!;
    const dm = drop.master;
    try {
      if ((dm.level ?? 'component') !== (keep.level ?? 'component')) throw new Skip(`its level is ${dm.level ?? 'component'}, the kept master's is ${keep.level ?? 'component'}`);
      if (JSON.stringify(dm.size ?? null) !== JSON.stringify(keep.size ?? null)) throw new Skip(`its size is ${dm.size ? dm.size.join('x') : 'unset'}, the kept master's is ${keep.size ? keep.size.join('x') : 'unset'} (an instance would draw at another scale)`);
      const refs = useRefsOf(drop.html).map((r) => r.master.split('/').pop()!);
      const loop = refs.find((r) => r === keep.name || allDrops.has(r));
      if (loop) throw new Skip(`it draws '${loop}', which is being folded too; fold that one first`);
      let dtree: HNode[];
      try { dtree = parseHtmlTree(drop.html); } catch (err) { throw new Skip(`it does not parse as a tree: ${(err as Error).message}`); }
      if (cssOf(dtree) !== keepCss) throw new Skip('its CSS (<style>) differs from the kept master\'s; make the CSS the same first (a prop cannot change CSS)');
      if (scriptsOf(dtree) !== keepScripts) throw new Skip('its <script> differs from the kept master\'s');
      const d: Draft = { values: {}, texts: new Map(), attrs: new Map(), shows: new Map(), inserts: new Map(), newProps: {}, taken: new Set(), structural: false, changed: [], top: false };
      alignChildren(st, d, drop.html, tree, dtree, null, 0);
      const sees = cssSeesChange(pageCss, tree, d.changed);
      if (sees) throw new Skip(`a part is only on one side and the page CSS '${short(sees)}' can see it (sibling order, :has, :empty or display !important): a hidden part would change how it draws`);
      // The page's fill rule (`[data-dc-use]>[data-dc-use]:only-child`) reads a lone nested master.
      if (d.top && (loneUse(tree) || loneUse(dtree))) throw new Skip('a part is only on one side beside a lone nested master: the page\'s fill rule reads :only-child, a hidden part would change it');
      // The drop's own props: a prop the kept master never had takes the drop's default; one it
      // has with another default is set by the drop's variant.
      const dropReads = new Set(placeholders(drop.html));
      for (const [k, v] of Object.entries(dm.props ?? {})) {
        if (!dropReads.has(k)) continue;
        if (st.props[k] === undefined && d.newProps[k] === undefined) d.newProps[k] = v;
        else if ((st.props[k] ?? d.newProps[k]) !== v && d.values[k] === undefined) setValue(d, k, v);
      }
      for (const k of dropReads) if (st.props[k] === undefined && d.newProps[k] === undefined && dm.props?.[k] === undefined) d.newProps[k] = '';
      const newSlots = [...d.texts.values(), ...d.attrs.values(), ...d.shows.values(), ...d.inserts.values()];
      const propCount = Object.keys(st.props).length + Object.keys(d.newProps).length + newSlots.length;
      if (propCount > MAX_PROPS) throw new Skip(`the kept master would hold ${propCount} props (at most ${MAX_PROPS})`);
      const dropVariants = Object.keys(dm.variants ?? {});
      const needBase = Object.keys(d.values).length > 0 || dropVariants.length > 0;
      if (Object.keys(variants).length + (needBase ? 1 : 0) + dropVariants.length > MAX_VARIANTS) throw new Skip(`the kept master would hold over ${MAX_VARIANTS} variants`);
      // Commit.
      for (const s of d.texts.values()) { st.texts.set(s.node.start, s); st.props[s.name] = s.def; st.added.push(s.name); }
      for (const [k, s] of d.attrs) { st.attrs.set(k, s); st.props[s.name] = s.def; st.added.push(s.name); }
      for (const s of d.shows.values()) { st.shows.set(s.el.start, s); st.props[s.name] = ''; st.added.push(s.name); }
      for (const [k, s] of d.inserts) { st.inserts.set(k, s); st.props[s.name] = s.text ? '' : HIDE; st.added.push(s.name); }
      for (const [k, v] of Object.entries(d.newProps)) { st.props[k] = v; st.added.push(k); }
      for (const n of d.taken) st.taken.add(n);
      for (const s of dm.states ?? []) states.add(s);
      const values = Object.fromEntries(Object.entries(d.values).filter(([k, v]) => st.props[k] !== v));
      let base = '';
      if (Object.keys(values).length || dropVariants.length) {
        base = variantName(keep.name, dropName, variants, takenVariants);
        takenVariants.add(base);
        variants[base] = values;
        made[dropName] = base;
      }
      map[dropName] = base;
      for (const v of dropVariants) {
        const name = variantName(keep.name, `${base}-${v}`.slice(0, 64), variants, takenVariants);
        takenVariants.add(name);
        variants[name] = { ...values, ...(dm.variants![v]) };
        map[`${dropName}/${v}`] = name;
      }
      folded.push(dropName);
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
      skipped.push({ drop: dropName, reason: err.message });
    }
  }
  const html = emit(st);
  const master: DesignMaster = { ...keep };
  if (Object.keys(st.props).length) master.props = st.props;
  if (Object.keys(variants).length) master.variants = variants;
  if (states.size) master.states = [...states];
  const problem = designFieldsProblem({ kind: 'html', html, master });
  if (problem) {
    return { master: keep, html: keepEntry.html, folded: [], map: {}, added: [], variants: {}, skipped: [...skipped, ...folded.map((drop) => ({ drop, reason: `the folded master would be refused: ${problem}` }))] };
  }
  return { master, html, folded, skipped, map, added: [...new Set(st.added)], variants: made };
}

function scriptsOf(nodes: HNode[]): string {
  const out: string[] = [];
  const walk = (list: HNode[]) => {
    for (const n of list) {
      if (n.type !== 'el') continue;
      if (n.tag === 'script') out.push(n.raw ?? '');
      else walk(n.children);
    }
  };
  walk(nodes);
  return out.join('\n').replace(/\s+/g, ' ').trim();
}

interface Drawn { tree: string; body: string; css: string; problems: string; used: string[]; design: BoardDesign }

/** What an expansion draws, for comparing: the visible tree, the CSS and the masters it reached. */
function drawn(design: BoardDesign, master: string, variant: string | undefined): Drawn {
  const x = expandUse(design, { master, ...(variant ? { variant } : {}) });
  const problems = x.problems.filter((p) => p.code === 'missing-prop' || p.code === 'unknown-variant').map((p) => p.code).sort().join(',');
  if (x.aborted) return { tree: `aborted:${x.aborted}`, body: '', css: '', problems, used: [], design };
  let tree: string;
  try { tree = visibleTree(x.body); } catch { tree = `unparsed:${x.body}`; }
  return { tree, body: x.body, css: x.styles.replace(/\s+/g, ' ').trim(), problems, used: x.used, design };
}

/** A master's own CSS (its `<style>` blocks), whitespace folded as `drawn` folds it; null when it cannot be read. */
function masterCss(design: BoardDesign, key: string): string | null {
  const slash = key.indexOf('/');
  let entry: MasterEntry | undefined;
  if (slash < 0) entry = design.masters.get(key);
  else {
    const L = design.libraries.get(key.slice(0, slash));
    entry = L?.state === 'ok' ? L.design.masters.get(key.slice(slash + 1)) : undefined;
  }
  if (!entry) return null;
  try { return cssOf(parseHtmlTree(entry.html)); } catch { return null; }
}

/** What the visible elements of an expanded body carry: their classes and their `data-dc-use` labels. */
interface Visible { classes: Set<string>; uses: string[] }

function visibleMarks(body: string): Visible {
  const out: Visible = { classes: new Set(), uses: [] };
  const walk = (nodes: HNode[]) => {
    for (const n of nodes) {
      if (n.type !== 'el') continue;
      const val = (name: string) => { const a = n.attrs.find((x) => x.name === name); return a ? decodeEntities(a.value ?? '') : null; };
      if (hiddenByStyle(val('style'))) continue;
      for (const c of (val('class') ?? '').split(/\s+/)) if (c) out.classes.add(c);
      const use = val('data-dc-use');
      if (use !== null) out.uses.push(use);
      walk(n.children);
    }
  };
  walk(parseHtmlTree(body));
  return out;
}

const RULE_RE = /([^{};]+)\{([^{}]*)\}/g;
const IMPORT_RE = /@import\s+(?:url\(\s*(?:'[^']*'|"[^"]*"|[^)]*)\s*\)|'[^']*'|"[^"]*")[^;]*;/g;
const USE_ATTR_RE = /^\[\s*data-dc-use\s*([\^$*~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*))\s*\]$/;
const foldCss = (s: string) => s.replace(/\s+/g, ' ').replace(/\s*([{}:;,>~+])\s*/g, '$1').trim();
const ruleKey = (sel: string, body: string) => `${foldCss(sel)}{${foldCss(body).replace(/;$/, '')}}`;

/** True when a `[data-dc-use…]` selector matches the label `v`. */
function useAttrMatches(op: string, want: string, v: string): boolean {
  switch (op) {
    case '=': return v === want;
    case '^=': return want !== '' && v.startsWith(want);
    case '$=': return want !== '' && v.endsWith(want);
    case '*=': return want !== '' && v.includes(want);
    case '~=': return v.split(/\s+/).includes(want);
    default: return v === want || v.startsWith(`${want}-`);
  }
}

/**
 * True when a rule styles only elements no visible part carries: in each selector the subject, or
 * an ancestor reached through descendant/child combinators only (a hidden element hides its whole
 * subtree; a sibling is not inside it), carries a class no visible part has, or a
 * `[data-dc-use…]` test no visible master wrapper passes.
 */
function selectorOnlyHidden(selector: string, visible: Visible): boolean {
  const brackets: string[] = [];
  const masked = selector.replace(/\[[^\]]*\]/g, (m) => `[${brackets.push(m) - 1}]`).replace(/\([^()]*\)/g, '');
  for (const part of masked.split(',')) {
    const tokens = part.trim().replace(/\s*([>~+])\s*/g, ' $1 ').split(/\s+/).filter(Boolean);
    let hidden = false;
    for (let i = tokens.length - 1; i >= 0 && !hidden; i -= 2) {
      const classes = [...tokens[i].matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((c) => c[1]);
      if (classes.some((c) => !visible.classes.has(c))) hidden = true;
      for (const b of tokens[i].matchAll(/\[(\d+)\]/g)) {
        const m = USE_ATTR_RE.exec(brackets[Number(b[1])] ?? '');
        if (m && !visible.uses.some((v) => useAttrMatches(m[1], m[2] ?? m[3] ?? m[4] ?? '', v))) hidden = true;
      }
      const comb = tokens[i - 1];
      if (comb === '~' || comb === '+') break;
      if (comb !== '>') i += 1; // a descendant combinator is the whitespace itself: the next token is a compound
    }
    if (!hidden) return false;
  }
  return true;
}

/**
 * True when CSS added to the page changes nothing visible: each rule is one the page already has
 * (a sheet every master repeats: the same rules give the same look, as `sharedClassProblems`
 * holds) or styles only hidden parts; an `@import` the page already has and empty at-rule shells
 * are all that may remain. Anything else (a new tag rule, `*`, `@font-face`, a keyframe) could
 * reach a visible part: false.
 */
function addedCssHarmless(css: string, page: string, visible: Visible): boolean {
  const known = new Set([...page.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(RULE_RE)].map((m) => ruleKey(m[1], m[2])));
  // An @import first: its URL may hold `;` (a font list).
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(IMPORT_RE, (m) => (page.includes(m.replace(/\s+/g, ' ').trim()) ? '' : m));
  rest = rest.replace(RULE_RE, (all, sel: string, body: string) => (known.has(ruleKey(sel, body)) || selectorOnlyHidden(sel, visible) ? '' : all));
  for (let prev = ''; prev !== rest;) { prev = rest; rest = rest.replace(/@[^{};]+\{\s*\}/g, ''); }
  return rest.trim() === '';
}

/**
 * Before and after draw the same: the same visible tree and problems, and the same CSS, except
 * that the CSS of a master only the after side reaches (a nested master inside a part now hidden)
 * may be added when it changes nothing visible (`addedCssHarmless`); the CSS the page had stays in
 * its order.
 */
function drawsSame(a: Drawn, b: Drawn, renamed?: [string, string]): boolean {
  if (a.tree !== b.tree || a.problems !== b.problems) return false;
  if (a.css === b.css) return true;
  // `renamed`: a folded master drawn before is the kept one after (the same CSS, checked by the fold).
  const had = new Set(a.used.map((k) => (renamed && k === renamed[0] ? renamed[1] : k)));
  let visible: Visible;
  try { visible = visibleMarks(b.body); } catch { return false; }
  // The page CSS is each reached master's block in first-use order: rebuild it by block (a sheet
  // many masters repeat makes a text search land on the wrong block), and refuse when the rebuild
  // is not exactly what the page holds.
  const join = (list: string[]) => list.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const blocks: [string, string][] = [];
  for (const key of b.used) {
    const css = masterCss(b.design, key);
    if (css === null) return false;
    blocks.push([key, css]);
  }
  if (join(blocks.map(([, css]) => css)) !== b.css) return false;
  const kept: string[] = [];
  for (const [key, css] of blocks) {
    if (had.has(key)) kept.push(css);
    else if (css && !addedCssHarmless(css, a.css, visible)) return false;
  }
  return join(kept) === a.css;
}

/** The kept master's variant ('' = its defaults) that draws differently after the fold, or null. */
function keepChanged(design: BoardDesign, keepEntry: MasterEntry, r: FoldResult): string | null {
  if (!r.folded.length) return null;
  const after: BoardDesign = { ...design, masters: new Map(design.masters).set(keepEntry.master.name, { ...keepEntry, master: r.master, html: r.html }) };
  for (const v of [undefined, ...Object.keys(keepEntry.master.variants ?? {})]) {
    if (!drawsSame(drawn(design, keepEntry.master.name, v), drawn(after, keepEntry.master.name, v))) return v ?? '';
  }
  return null;
}

/**
 * The safety net: every folded master (and each of its variants) drawn before, against the kept
 * master drawn with the variant it maps to after; and the kept master's own defaults and variants
 * before and after. A mismatch skips that drop (for the kept master: each drop that changes it alone).
 */
function checkDraws(design: BoardDesign, keepEntry: MasterEntry, r: FoldResult, pageCss: string): FoldSkip[] {
  if (!r.folded.length) return [];
  const after: BoardDesign = { ...design, masters: new Map(design.masters).set(keepEntry.master.name, { ...keepEntry, master: r.master, html: r.html }) };
  const keepName = keepEntry.master.name;
  const changed = keepChanged(design, keepEntry, r);
  if (changed !== null) {
    // Find the drops that change it on their own (one fold each: linear); the rest fold on. When
    // none does alone, only their mix does: every one is skipped.
    const alone = r.folded.filter((drop) => keepChanged(design, keepEntry, foldOnce(design, keepEntry, [drop], pageCss)) !== null);
    return (alone.length ? alone : r.folded).map((drop) => ({ drop, reason: `folding would change how '${keepName}'${changed ? `/${changed}` : ''} itself draws; not folded` }));
  }
  const bad: FoldSkip[] = [];
  for (const drop of r.folded) {
    const dm = design.masters.get(drop)!.master;
    for (const v of [undefined, ...Object.keys(dm.variants ?? {})]) {
      const target = v ? r.map[`${drop}/${v}`] : r.map[drop];
      if (!drawsSame(drawn(design, drop, v), drawn(after, keepName, target || undefined), [drop, keepName])) {
        bad.push({ drop, reason: `the folded master would not draw '${drop}${v ? `/${v}` : ''}' the same (a part it could not express as a prop); not folded` });
        break;
      }
    }
  }
  return bad;
}
