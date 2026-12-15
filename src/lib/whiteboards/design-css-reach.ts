/**
 * Which page CSS can tell a hidden part from an absent one (design merge --auto-props).
 *
 * A fold keeps a part only one master had as a hidden part of the kept master. The browser then
 * draws the kept master's uses the same unless a CSS rule SEES that part: a relational selector
 * bound to the part itself, one of its siblings or an ancestor (`:has`, `+`, `~`, `:nth-*`,
 * `:first/last/only-*`, `:empty`), or a `display ... !important` that would show it again.
 *
 * Each selector is split into compounds and matched right to left against the kept master's
 * tree (open above it: whatever is outside the master may match anything). A rule blocks the
 * fold only when it can match with its relational compound bound to an element the change
 * reaches. Rules between uses (`.grid > [data-dc-use] + [data-dc-use]`) bind to elements outside
 * the master and never block.
 */
import type { HElement, HNode } from './design-autoprops.js';

/** A part one side has: `el` (kept hidden or dropped inserted), under `parent` in the kept tree (null = the master's top). */
export interface ChangedPart { el: HElement; parent: HElement | null }

interface Rule { sel: string; important: boolean }

const SIBLING_PSEUDO = /:(?:nth-(?:last-)?(?:child|of-type)\(|(?:first|last|only)-(?:child|of-type)\b)/i;
const RELATIONAL = /:has\(|:empty\b|:nth-|:(?:first|last|only)-(?:child|of-type)\b/i;
const IMPORTANT_DISPLAY = /(?:^|[;{\s])display\s*:[^;}]*!\s*important/i;

const cache = new Map<string, Rule[]>();

/** The rules worth checking: relational selectors and display !important (deduplicated). */
function rulesOf(css: string): Rule[] {
  const hit = cache.get(css);
  if (hit) return hit;
  const seen = new Set<string>();
  const out: Rule[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const head = m[1].trim();
    if (!head || head.startsWith('@')) continue;
    const important = IMPORTANT_DISPLAY.test(`;${m[2]}`);
    for (const sel of splitTop(head, ',')) {
      const s = sel.trim();
      if (!s) continue;
      const relational = RELATIONAL.test(s) || hasSiblingCombinator(s);
      if (!relational && !important) continue;
      const key = `${important ? '!' : ''}${s}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ sel: s, important });
    }
  }
  if (cache.size > 8) cache.clear();
  cache.set(css, out);
  return out;
}

/** Split at `sep` outside (), [] and quotes. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', cur = '';
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

interface Parsed { compounds: string[]; combs: string[] }

/** Compounds and the combinators between them (' ', '>', '+', '~'), at the top level only. */
function parseSelector(sel: string): Parsed {
  const compounds: string[] = [];
  const combs: string[] = [];
  let depth = 0, quote = '', cur = '', pending: string | null = null;
  const flush = () => {
    if (!cur) return;
    if (compounds.length) combs.push(pending ?? ' ');
    compounds.push(cur);
    cur = '';
    pending = null;
  };
  for (const ch of sel.trim()) {
    if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && (ch === '>' || ch === '+' || ch === '~')) { flush(); pending = ch; continue; }
    if (depth === 0 && /\s/.test(ch)) { flush(); continue; }
    cur += ch;
  }
  flush();
  return { compounds, combs };
}

function hasSiblingCombinator(sel: string): boolean {
  return parseSelector(sel).combs.some((c) => c === '+' || c === '~');
}

// ─── the tree, open above the master ────────────────────────────────────────

/** Outside the master: matches anything, with unknown parents and siblings. */
const OUTSIDE = Symbol('outside');
/** The use's own wrapper (`<div data-dc-use …>`), the parent of the master's top parts. */
const WRAPPER = Symbol('wrapper');
/** Whatever a nested master draws inside its `<dc-use>`: unknown, matches anything. */
interface Inner { inner: HElement }
type Node = HElement | typeof OUTSIDE | typeof WRAPPER | Inner;

interface Tree {
  parent: Map<HElement, HElement | typeof WRAPPER>;
  kids: Map<HElement | typeof WRAPPER, HElement[]>;
  /** Elements placed without a known position among their siblings (inserted parts). */
  loose: Set<HElement>;
}

function elementsOf(nodes: HNode[]): HElement[] {
  return nodes.filter((n): n is HElement => n.type === 'el' && n.tag !== 'style' && n.tag !== 'script');
}

function buildTree(top: HNode[], inserted: ChangedPart[]): Tree {
  const t: Tree = { parent: new Map(), kids: new Map(), loose: new Set() };
  const add = (list: HElement[], p: HElement | typeof WRAPPER) => {
    t.kids.set(p, [...(t.kids.get(p) ?? []), ...list]);
    for (const el of list) {
      t.parent.set(el, p);
      if (el.tag !== 'dc-use') add(elementsOf(el.children), el);
    }
  };
  add(elementsOf(top), WRAPPER);
  for (const c of inserted) {
    if (t.parent.has(c.el)) continue;
    add([c.el], c.parent ?? WRAPPER);
    t.loose.add(c.el);
  }
  return t;
}

function parentOf(t: Tree, n: Node): Node {
  if (n === OUTSIDE || n === WRAPPER) return OUTSIDE;
  if (typeof n === 'object' && 'inner' in n) return n.inner;
  return t.parent.get(n) ?? OUTSIDE;
}

/**
 * The siblings that may come right before `n` (`adjacent`) and anywhere before it (`before`); an
 * inserted part's place may be anywhere among its siblings. null: unknown (outside the master).
 */
function prevSiblings(t: Tree, n: Node): { adjacent: Node[]; before: Node[] } | null {
  if (n === OUTSIDE || n === WRAPPER) return null;
  if (typeof n === 'object' && 'inner' in n) return null;
  const p = t.parent.get(n);
  if (p === undefined) return null;
  const kids = t.kids.get(p) ?? [];
  if (t.loose.has(n)) { const others = kids.filter((k) => k !== n); return { adjacent: others, before: others }; }
  const fixed = kids.filter((k) => !t.loose.has(k));
  const loose = kids.filter((k) => t.loose.has(k));
  const i = fixed.indexOf(n);
  return { adjacent: [...(i > 0 ? [fixed[i - 1]] : []), ...loose], before: [...fixed.slice(0, i), ...loose] };
}

// ─── compound matching ──────────────────────────────────────────────────────

function attr(el: HElement, name: string): string | null | undefined {
  const a = el.attrs.find((x) => x.name === name);
  return a === undefined ? undefined : a.value ?? '';
}

/** Can `compound` match `n`? Pseudo-classes are taken as possible (their truth is what may change). */
function compoundMatches(compound: string, n: Node): boolean {
  if (n === OUTSIDE || (typeof n === 'object' && 'inner' in n)) return true;
  // Pseudo-elements and pseudo-classes (with their arguments) are not tested here.
  const body = stripPseudo(compound);
  let tag = 'div';
  let attrs: (name: string) => string | null | undefined;
  if (n === WRAPPER) {
    attrs = (name) => (name.startsWith('data-dc-') || name === 'class' || name === 'style' ? '*' : undefined);
  } else {
    tag = n.tag === 'dc-use' ? 'div' : n.tag.toLowerCase();
    const el = n;
    attrs = (name) => {
      if (n.tag === 'dc-use' && name.startsWith('data-dc-')) return '*';
      const v = attr(el, name);
      return v !== undefined && v !== null && /\{\{/.test(v) ? '*' : v;
    };
  }
  const tm = /^([a-zA-Z][\w-]*|\*)/.exec(body);
  if (tm && tm[1] !== '*' && tm[1].toLowerCase() !== tag) return false;
  const cls = attrs('class');
  for (const m of body.matchAll(/\.((?:\\.|[\w-])+)/g)) {
    if (cls === '*') continue;
    const want = m[1].replace(/\\/g, '');
    if (!cls || !cls.split(/\s+/).includes(want)) return false;
  }
  for (const m of body.matchAll(/#((?:\\.|[\w-])+)/g)) {
    const id = attrs('id');
    if (id !== '*' && id !== m[1].replace(/\\/g, '')) return false;
  }
  for (const m of body.matchAll(/\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*("[^"]*"|'[^']*'|[^\]\s]+)\s*(?:[iIsS]\s*)?)?\]/g)) {
    const v = attrs(m[1].toLowerCase());
    if (v === undefined || v === null) return false;
    if (v === '*' || !m[2]) continue;
    const want = m[3].replace(/^["']|["']$/g, '');
    const ok = m[2] === '=' ? v === want
      : m[2] === '^=' ? v.startsWith(want)
        : m[2] === '$=' ? v.endsWith(want)
          : m[2] === '*=' ? v.includes(want)
            : m[2] === '~=' ? v.split(/\s+/).includes(want)
              : v === want || v.startsWith(`${want}-`);
    if (!ok) return false;
  }
  return true;
}

function stripPseudo(compound: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < compound.length; i++) {
    const ch = compound[i];
    if (depth === 0 && ch === ':') {
      // skip the pseudo name and its (…) argument
      let j = i + 1;
      if (compound[j] === ':') j++;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      if (compound[j] === '(') {
        let d = 0;
        for (; j < compound.length; j++) { if (compound[j] === '(') d++; else if (compound[j] === ')' && --d === 0) { j++; break; } }
      }
      i = j - 1;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    out += ch;
  }
  return out;
}

/** The arguments of every `:has(…)` in a compound. */
function hasArgs(compound: string): string[] {
  const out: string[] = [];
  const re = /:has\(/gi;
  for (let m = re.exec(compound); m; m = re.exec(compound)) {
    let d = 1, j = m.index + m[0].length;
    const start = j;
    for (; j < compound.length && d > 0; j++) { if (compound[j] === '(') d++; else if (compound[j] === ')') d--; }
    out.push(compound.slice(start, j - 1));
  }
  // `:is(:has(x))`, `:not(:has(x))`: the regex above already finds the nested ones.
  return out;
}

// ─── matching with a binding ────────────────────────────────────────────────

/**
 * Can `p` match `n` such that `bind(i, el)` holds for at least one compound i bound to el?
 * (Right to left; whatever lies outside the master matches anything, bound only through `:has`.)
 */
function matches(t: Tree, p: Parsed, i: number, n: Node, bind: (i: number, n: Node) => boolean, hit: boolean, budget: { n: number }): boolean {
  if (--budget.n < 0) return true; // too deep to tell: count it as seen (the safe side)
  if (n === OUTSIDE) return hit || boundOutside(p, i, bind);
  if (!compoundMatches(p.compounds[i], n)) return false;
  const h = hit || bind(i, n);
  if (i === 0) return h;
  const comb = p.combs[i - 1];
  if (comb === '>') return matches(t, p, i - 1, parentOf(t, n), bind, h, budget);
  if (comb === ' ') {
    for (let a = parentOf(t, n); ; a = parentOf(t, a)) {
      if (matches(t, p, i - 1, a, bind, h, budget)) return true;
      if (a === OUTSIDE) return false;
    }
  }
  const prev = prevSiblings(t, n);
  if (prev === null) return h || boundOutside(p, i - 1, bind);
  return (comb === '+' ? prev.adjacent : prev.before).some((s) => matches(t, p, i - 1, s, bind, h, budget));
}

/** Compounds 0..i lie outside the master: bound only when one of them may be (a `:has` ancestor). */
function boundOutside(p: Parsed, i: number, bind: (i: number, n: Node) => boolean): boolean {
  for (let j = i; j >= 0; j--) if (bind(j, OUTSIDE)) return true;
  return false;
}

/** Every node a selector's subject may be: the master's elements, the wrapper, what nested masters draw. */
function subjects(t: Tree): Node[] {
  const out: Node[] = [WRAPPER];
  for (const el of t.parent.keys()) {
    out.push(el);
    if (el.tag === 'dc-use') out.push({ inner: el });
  }
  return out;
}

function subtree(el: HElement): HElement[] {
  const out: HElement[] = [el];
  if (el.tag !== 'dc-use') for (const c of elementsOf(el.children)) out.push(...subtree(c));
  return out;
}

function ancestors(t: Tree, el: HElement): Node[] {
  const out: Node[] = [];
  for (let a = parentOf(t, el); ; a = parentOf(t, a)) { out.push(a); if (a === OUTSIDE) break; }
  return out;
}

/**
 * The first page rule that can see a changed part, or null. `top` is the kept master's parsed
 * tree; `changed` every part only one side has (kept hidden, or dropped inserted).
 */
export function cssSeesChange(css: string, top: HNode[], changed: readonly ChangedPart[]): string | null {
  if (!changed.length) return null;
  const rules = rulesOf(css);
  if (!rules.length) return null;
  const t = buildTree(top, [...changed]);
  const all = subjects(t);
  for (const c of changed) {
    const sibs = new Set<Node>(t.kids.get(c.parent ?? WRAPPER) ?? []);
    const anc = ancestors(t, c.el);
    const parent = c.parent ?? WRAPPER;
    const inC = new Set<HElement>(subtree(c.el));
    for (const r of rules) {
      const p = parseSelector(r.sel);
      if (!p.compounds.length) continue;
      if (r.important) {
        // display !important on the hidden part itself would show it again.
        if (matches(t, p, p.compounds.length - 1, c.el, () => true, false, { n: 2000 })) return r.sel;
      }
      // Which compound bound to which element makes the change visible to this rule.
      const bind = (i: number, n: Node): boolean => {
        const comp = p.compounds[i];
        const left = i > 0 ? p.combs[i - 1] : null;
        const right = i < p.combs.length ? p.combs[i] : null;
        if ((SIBLING_PSEUDO.test(comp) || left === '+' || left === '~' || right === '+' || right === '~') && sibs.has(n)) return true;
        if (/:empty\b/i.test(comp) && n === parent) return true;
        if (/:has\(/i.test(comp)) {
          // An ancestor's `:has(x)` (or a sibling's `:has(+ x)`, `:has(~ x)`) sees the part when
          // x can match inside it (a nested master inside it may draw anything).
          return hasArgs(comp).some((arg) => splitTop(arg, ',').some((a) => {
            const sibling = /^\s*[+~]/.test(a);
            if (!(sibling ? sibs.has(n) : anc.includes(n))) return false;
            const ap = parseSelector(a.replace(/^\s*[>+~]\s*/, ''));
            if (!ap.compounds.length) return false;
            const last = ap.compounds[ap.compounds.length - 1];
            return [...inC].some((e) => e.tag === 'dc-use' || compoundMatches(last, e));
          }));
        }
        return false;
      };
      if (!RELATIONAL.test(r.sel) && !p.combs.some((x) => x === '+' || x === '~')) continue;
      for (const s of all) {
        if (matches(t, p, p.compounds.length - 1, s, bind, false, { n: 2000 })) return r.sel;
      }
    }
  }
  return null;
}
