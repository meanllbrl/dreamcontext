/**
 * What a drawn design page SHOWS, read from its markup and CSS without a browser. One screen
 * master often holds every variant of a flow (`data-v="a b"` blocks the others hide by CSS), so
 * comparing source marks all of them when one changes. Here each element carries only the
 * declarations that reach it, and an element the CSS certainly hides is left out: a block or a
 * rule of another variant changes nothing.
 *
 * Certain means certain: a rule behind a media query, a hover or a selector this file does not know
 * counts as "maybe". It is compared (a needless mark is possible), and it never hides anything.
 *
 * Pure (no DOM, no file system): the server marks screens with it (design-changes.ts) and the
 * viewer finds the changed places with it (dashboard changedParts.ts).
 */

export interface LookNode {
  tag: string;
  attrs: Record<string, string>;
  /** Its own text, not its children's: each run and the child it stands before. */
  text: TextRun[];
  kids: LookNode[];
}
export interface TextRun { at: number; say: string }

export interface Look {
  /** Drawn at all; nothing under an undrawn one is looked at. */
  drawn: (n: LookNode) => boolean;
  /** The element's own look: its visible attributes and the declarations that reach it, in cascade order. */
  own: (n: LookNode) => string;
  /** Its text among its DRAWN children: a hidden child between two runs parts nothing. */
  runs: (n: LookNode) => TextRun[];
  /** The whole page's look as one string. */
  page: () => string;
}

// ─── markup ──────────────────────────────────────────────────────────────────

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);
/** An open one of these ends where the next begins. */
const ENDS_SELF = new Set(['li', 'option', 'tr', 'td', 'th', 'dt', 'dd', 'p']);
const TAG_RE = /<!--[\s\S]*?(?:-->|$)|<!(?:[^>]*)>|<\/([a-zA-Z][^\s/>]*)[^>]*>|<([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, k: string) => ENTITIES[k]);
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A page's markup as a tree under its `<body>`. */
export function readMarkup(html: string): LookNode {
  const body: LookNode = { tag: 'body', attrs: {}, text: [], kids: [] };
  const open: LookNode[] = [body];
  const say = (s: string) => {
    const t = squash(s);
    const top = open[open.length - 1];
    if (t) top.text.push({ at: top.kids.length, say: t });
  };
  const re = new RegExp(TAG_RE.source, 'g');
  let at = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    say(html.slice(at, m.index));
    at = re.lastIndex;
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = open.length - 1; i > 0; i -= 1) if (open[i].tag === tag) { open.length = i; break; }
      continue;
    }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (ENDS_SELF.has(tag) && open.length > 1 && open[open.length - 1].tag === tag) open.pop();
    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const a of m[3].matchAll(ATTR_RE)) { const k = a[1].toLowerCase(); if (!(k in attrs)) attrs[k] = plain(a[2] ?? a[3] ?? a[4] ?? ''); }
    const node: LookNode = { tag, attrs, text: [], kids: [] };
    open[open.length - 1].kids.push(node);
    if (RAW.has(tag)) {
      const end = html.slice(at).search(new RegExp(`</${tag}`, 'i'));
      const stop = end < 0 ? html.length : at + end;
      const inside = squash(html.slice(at, stop));
      if (inside) node.text.push({ at: 0, say: inside });
      const close = html.indexOf('>', stop);
      at = close < 0 ? html.length : close + 1;
      re.lastIndex = at;
      continue;
    }
    const drawing = open.some((n) => n.tag === 'svg' || n.tag === 'math') || tag === 'svg';
    if (!VOID.has(tag) && !(drawing && /\/\s*$/.test(m[3]))) open.push(node);
  }
  say(html.slice(at));
  return body;
}

// ─── CSS ─────────────────────────────────────────────────────────────────────

interface AttrTest { name: string; op: string; value: string; fold: boolean }
interface Pseudo { name: string; arg: string; list: Complex[] | null }
interface Compound { tag: string | null; ids: string[]; classes: string[]; attrs: AttrTest[]; pseudos: Pseudo[] }
interface Step { comb: string; on: Compound }
interface Complex { text: string; steps: Step[]; element: string; weight: number }
interface Rule { ctx: string; sel: Complex; decls: string; order: number }
interface Sheet { rules: Rule[]; frames: { name: string; text: string }[]; /** Kept whole: font faces, imports, selectors this file cannot read. */ rest: string[]; readsAttrs: boolean }

/** Split at the top level only, never inside brackets or quotes. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '\\') { i += 1; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (c === sep && depth <= 0) { out.push(s.slice(from, i)); from = i + 1; }
  }
  out.push(s.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

const IDENT = '(?:[-_a-zA-Z0-9\\u00a0-\\uffff]|\\\\.)+';
const unescaped = (s: string) => s.replace(/\\(.)/g, '$1');
const LEGACY_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);
const SELECTOR_LISTS = new Set(['is', 'where', 'not', 'has', 'matches']);

/** The index after the bracket that `s[at]` opens, or -1. */
function closeOf(s: string, at: number): number {
  let depth = 0;
  let quote = '';
  for (let i = at; i < s.length; i += 1) {
    const c = s[i];
    if (c === '\\') { i += 1; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (!depth) return i + 1; }
  }
  return -1;
}

/** One selector, or null when it holds something this file cannot read. `relative`: inside `:has()`. */
function readSelector(raw: string, relative = false): Complex | null {
  const text = squash(raw);
  const steps: Step[] = [];
  let element = '';
  let weight = 0;
  let i = 0;
  let comb = relative ? ' ' : '';
  const take = (re: RegExp) => { const r = new RegExp(re.source, 'y'); r.lastIndex = i; const m = r.exec(text); if (m) i = r.lastIndex; return m; };
  while (i < text.length) {
    const c = take(/\s*([>+~])\s*|\s+/);
    if (c) {
      if (!steps.length && !relative) return null;
      comb = c[1] ?? ' ';
    }
    const on: Compound = { tag: null, ids: [], classes: [], attrs: [], pseudos: [] };
    const from = i;
    const tag = take(new RegExp(`\\*|${IDENT}`));
    if (tag) { on.tag = tag[0] === '*' ? null : tag[0].toLowerCase(); if (on.tag) weight += 1; }
    for (;;) {
      let m = take(new RegExp(`\\.(${IDENT})`));
      if (m) { on.classes.push(unescaped(m[1])); weight += 1000; continue; }
      m = take(new RegExp(`#(${IDENT})`));
      if (m) { on.ids.push(unescaped(m[1])); weight += 1_000_000; continue; }
      m = take(/\[\s*([-\w]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([iIsS])?\s*)?\]/);
      if (m) { on.attrs.push({ name: m[1].toLowerCase(), op: m[2] ?? '', value: m[3] ?? m[4] ?? unescaped(m[5] ?? ''), fold: /i/i.test(m[6] ?? '') }); weight += 1000; continue; }
      m = take(/(::?)([-\w]+)/);
      if (!m) break;
      const name = m[2].toLowerCase();
      let arg = '';
      if (text[i] === '(') {
        const end = closeOf(text, i);
        if (end < 0) return null;
        arg = text.slice(i + 1, end - 1).trim();
        i = end;
      }
      if (m[1] === '::' || LEGACY_ELEMENTS.has(name)) { element += `::${name}${arg ? `(${arg})` : ''}`; weight += 1; continue; }
      let list: Complex[] | null = null;
      if (SELECTOR_LISTS.has(name)) {
        const read = splitTop(arg, ',').map((s) => readSelector(s, name === 'has'));
        if (!read.length || read.some((x) => !x)) return null;
        list = read as Complex[];
        if (name !== 'where') weight += Math.max(...list.map((x) => x.weight));
      } else weight += 1000;
      on.pseudos.push({ name, arg, list });
    }
    if (i === from) return null;
    steps.push({ comb: steps.length || relative ? comb : '', on });
    comb = ' ';
  }
  return steps.length ? { text, steps, element, weight } : null;
}

const GROUPS = /^@(media|supports|container|layer|scope|starting-style)\b/i;

function readSheet(css: string): Sheet {
  const out: Sheet = { rules: [], frames: [], rest: [], readsAttrs: /\battr\(/.test(css) };
  let order = 0;
  const walk = (s: string, ctx: string) => {
    let from = 0;
    let i = 0;
    let quote = '';
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') { i += 2; continue; }
      if (quote) { if (c === quote) quote = ''; i += 1; continue; }
      if (c === '"' || c === "'") { quote = c; i += 1; continue; }
      if (c === ';') { const st = squash(s.slice(from, i)); if (st) out.rest.push(st); i += 1; from = i; continue; }
      if (c !== '{') { i += 1; continue; }
      const head = squash(s.slice(from, i));
      let depth = 1;
      let j = i + 1;
      let q = '';
      for (; j < s.length && depth; j += 1) {
        const d = s[j];
        if (d === '\\') { j += 1; continue; }
        if (q) { if (d === q) q = ''; continue; }
        if (d === '"' || d === "'") q = d;
        else if (d === '{') depth += 1;
        else if (d === '}') depth -= 1;
      }
      const inner = s.slice(i + 1, depth ? j : j - 1);
      i = j;
      from = j;
      if (GROUPS.test(head)) { walk(inner, `${ctx}${head} `); continue; }
      const frames = /^@(?:-webkit-)?keyframes\s+(\S+)/i.exec(head);
      if (frames) { out.frames.push({ name: frames[1].replace(/["']/g, ''), text: squash(inner) }); continue; }
      if (head.startsWith('@')) { out.rest.push(`${head}{${squash(inner)}}`); continue; }
      const decls = squash(inner);
      if (!decls) continue;
      for (const one of splitTop(head, ',')) {
        const sel = readSelector(one);
        if (sel) out.rules.push({ ctx, sel, decls, order: order += 1 });
        else out.rest.push(`${ctx}${squash(one)}{${decls}}`);
      }
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ' '), '');
  return out;
}

/** Every variant of one master is drawn with the same CSS: the last few sheets are kept read. */
const sheets = new Map<string, Sheet>();
function sheetOf(css: string): Sheet {
  let s = sheets.get(css);
  if (!s) {
    s = readSheet(css);
    if (sheets.size >= 6) sheets.delete(sheets.keys().next().value as string);
    sheets.set(css, s);
  }
  return s;
}

// ─── matching ────────────────────────────────────────────────────────────────

/** 0 no, 1 maybe (a hover, a form state, something unknown), 2 yes. */
type Sure = 0 | 1 | 2;
interface Place { node: LookNode; up: Place | null; at: number; kids: Place[]; classes: Set<string> }

function placesOf(node: LookNode, up: Place | null, at: number): Place {
  const p: Place = { node, up, at, kids: [], classes: new Set((node.attrs.class ?? '').split(/\s+/).filter(Boolean)) };
  p.kids = node.kids.map((k, i) => placesOf(k, p, i));
  return p;
}

function attrHolds(t: AttrTest, el: Place): boolean {
  const raw = Object.prototype.hasOwnProperty.call(el.node.attrs, t.name) ? el.node.attrs[t.name] : undefined;
  if (raw === undefined) return false;
  const has = t.fold ? raw.toLowerCase() : raw;
  const want = t.fold ? t.value.toLowerCase() : t.value;
  switch (t.op) {
    case '': return true;
    case '=': return has === want;
    case '~=': return !!want && has.split(/\s+/).includes(want);
    case '|=': return has === want || has.startsWith(`${want}-`);
    case '^=': return !!want && has.startsWith(want);
    case '$=': return !!want && has.endsWith(want);
    default: return !!want && has.includes(want);
  }
}

/** `2n+1`, `odd`, `3`: whether the 1-based `n` is in it; null when it cannot be read. */
function nth(arg: string, n: number): boolean | null {
  const s = arg.replace(/\s+/g, '').toLowerCase();
  const m = s === 'odd' ? ['', '2', '1'] : s === 'even' ? ['', '2', '0'] : /^([+-]?\d*)n([+-]\d+)?$/.exec(s);
  if (!m) return /^[+-]?\d+$/.test(s) ? n === Number(s) : null;
  const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : Number(m[1]);
  const b = Number(m[2] ?? 0);
  return a === 0 ? n === b : (n - b) % a === 0 && (n - b) / a >= 0;
}

const any = (list: readonly Complex[], el: Place): Sure => {
  let best: Sure = 0;
  for (const s of list) { const r = matches(s.steps, s.steps.length - 1, el, null); if (r > best) best = r; if (best === 2) break; }
  return best;
};

function hasInside(list: readonly Complex[], el: Place): Sure {
  let best: Sure = 0;
  for (const s of list) {
    const beside = s.steps[0].comb === '+' || s.steps[0].comb === '~';
    const queue = beside ? (el.up?.kids.slice(el.at + 1) ?? []) : [...el.kids];
    while (queue.length && best < 2) {
      const p = queue.pop()!;
      const r = matches(s.steps, s.steps.length - 1, p, el);
      if (r > best) best = r;
      queue.push(...p.kids);
    }
  }
  return best;
}

function pseudoHolds(p: Pseudo, el: Place): Sure {
  const yes = (b: boolean | null): Sure => (b === null ? 1 : b ? 2 : 0);
  const siblings = el.up?.kids ?? [el];
  const same = () => siblings.filter((s) => s.node.tag === el.node.tag);
  switch (p.name) {
    case 'is': case 'where': case 'matches': return any(p.list!, el);
    case 'not': return (2 - any(p.list!, el)) as Sure;
    case 'has': return hasInside(p.list!, el);
    case 'root': return yes(!el.up);
    case 'empty': return yes(!el.kids.length && !el.node.text.length);
    case 'first-child': return yes(el.at === 0);
    case 'last-child': return yes(el.at === siblings.length - 1);
    case 'only-child': return yes(siblings.length === 1);
    case 'nth-child': return yes(nth(p.arg, el.at + 1));
    case 'nth-last-child': return yes(nth(p.arg, siblings.length - el.at));
    case 'first-of-type': return yes(same()[0] === el);
    case 'last-of-type': return yes(same().at(-1) === el);
    case 'only-of-type': return yes(same().length === 1);
    case 'nth-of-type': return yes(nth(p.arg, same().indexOf(el) + 1));
    case 'nth-last-of-type': return yes(nth(p.arg, same().length - same().indexOf(el)));
    default: return 1;
  }
}

function compoundHolds(c: Compound, el: Place): Sure {
  if (c.tag && c.tag !== el.node.tag) return 0;
  for (const k of c.classes) if (!el.classes.has(k)) return 0;
  for (const id of c.ids) if (el.node.attrs.id !== id) return 0;
  for (const a of c.attrs) if (!attrHolds(a, el)) return 0;
  let sure: Sure = 2;
  for (const p of c.pseudos) { const r = pseudoHolds(p, el); if (!r) return 0; if (r < sure) sure = r; }
  return sure;
}

/** Whether `el` is where `comb` leads from `scope` (the element a `:has()` hangs on). */
function hangsOn(comb: string, el: Place, scope: Place): boolean {
  if (comb === '>') return el.up === scope;
  if (comb === '+') return el.up === scope.up && el.at === scope.at + 1;
  if (comb === '~') return el.up === scope.up && el.at > scope.at;
  for (let p = el.up; p; p = p.up) if (p === scope) return true;
  return false;
}

function matches(steps: readonly Step[], i: number, el: Place, scope: Place | null): Sure {
  const own = compoundHolds(steps[i].on, el);
  if (!own) return 0;
  if (i === 0) return scope && !hangsOn(steps[0].comb, el, scope) ? 0 : own;
  const before: Place[] = [];
  const siblings = el.up?.kids ?? [];
  switch (steps[i].comb) {
    case '>': if (el.up) before.push(el.up); break;
    case '+': if (el.at > 0) before.push(siblings[el.at - 1]); break;
    case '~': before.push(...siblings.slice(0, el.at)); break;
    default: for (let p = el.up; p; p = p.up) before.push(p);
  }
  let best: Sure = 0;
  for (const p of before) { const r = matches(steps, i - 1, p, scope); if (r > best) best = r; if (best === 2) break; }
  return (best < own ? best : own) as Sure;
}

// ─── the look ────────────────────────────────────────────────────────────────

/** Never drawn. */
const UNDRAWN = new Set(['style', 'script', 'link', 'template', 'meta', 'title']);
/** Names and paths of the tool's own, and a prototype's link: nothing he sees. */
const SILENT = /^data-(?:go$|dc-(?:use|path|state|lib)$|(?!dc-))/;

/** The last `display` a declaration block sets itself; a rule nested in it is another element's. */
function displayIn(decls: string): { none: boolean; important: boolean } | null {
  let hit: { none: boolean; important: boolean } | null = null;
  for (const d of splitTop(decls, ';')) {
    const m = /^display\s*:\s*(.+?)\s*(!\s*important)?$/i.exec(d);
    if (!m || (hit?.important && !m[2])) continue;
    hit = { none: m[1].trim().toLowerCase() === 'none', important: !!m[2] };
  }
  return hit;
}

export function lookOf(body: LookNode, css: string): Look {
  const sheet = sheetOf(css);
  const html = placesOf({ tag: 'html', attrs: {}, text: [], kids: [body] }, null, 0);
  // A rule is tried only on elements that carry its last part's class, attribute or tag.
  const buckets = new Map<string, Place[]>();
  const every: Place[] = [];
  const put = (k: string, p: Place) => { const b = buckets.get(k); if (b) b.push(p); else buckets.set(k, [p]); };
  const index = (p: Place) => {
    every.push(p);
    put(p.node.tag, p);
    for (const c of p.classes) put(`.${c}`, p);
    for (const a of Object.keys(p.node.attrs)) put(`[${a}`, p);
    p.kids.forEach(index);
  };
  index(html);
  const reach = new Map<Place, { rule: Rule; sure: Sure }[]>();
  for (const rule of sheet.rules) {
    const last = rule.sel.steps[rule.sel.steps.length - 1].on;
    const key = last.classes.length ? `.${last.classes[0]}` : last.attrs.length ? `[${last.attrs[0].name}` : last.tag;
    for (const p of key ? buckets.get(key) ?? [] : every) {
      const sure = matches(rule.sel.steps, rule.sel.steps.length - 1, p, null);
      if (!sure) continue;
      const list = reach.get(p);
      if (list) list.push({ rule, sure }); else reach.set(p, [{ rule, sure }]);
    }
  }
  const gone = new Set<LookNode>();
  const own = new Map<LookNode, string>();
  const used: string[] = [];
  /** An element's visible attributes and the declarations that reach it, weakest first. */
  const lines = (p: Place) => {
    const hits = (reach.get(p) ?? []).sort((a, b) => a.rule.sel.weight - b.rule.sel.weight || a.rule.order - b.rule.order);
    const decls = hits.map(({ rule, sure }) => `${rule.ctx}${sure === 2 ? rule.sel.element : rule.sel.text}{${rule.decls}}`);
    const attrs = Object.keys(p.node.attrs).filter((k) => sheet.readsAttrs || !SILENT.test(k)).sort().map((k) => `${k}=${p.node.attrs[k]}`);
    return { hits, decls, attrs };
  };
  const read = (p: Place) => {
    const { node } = p;
    if (UNDRAWN.has(node.tag) || (node.tag === 'a' && p.classes.has('dc-picture-area'))) { gone.add(node); return; }
    const { hits, decls, attrs } = lines(p);
    // Hidden only when a certain rule hides it and nothing that may apply outranks that rule.
    let none = false;
    let top = false;
    const tell = (d: { none: boolean; important: boolean } | null, sure: boolean) => {
      if (!d || (top && !d.important)) return;
      if (d.none && !sure) return;
      none = d.none;
      top = d.important;
    };
    for (const h of hits) if (!h.rule.sel.element) tell(displayIn(h.rule.decls), h.sure === 2 && !h.rule.ctx);
    if (node.attrs.style) tell(displayIn(node.attrs.style), true);
    if (none) { gone.add(node); return; }
    used.push(...decls, node.attrs.style ?? '');
    own.set(node, [...attrs, ...decls].join('\n'));
    p.kids.forEach(read);
  };
  read(html);
  // A hidden block that a drawn element points at (an icon of a sprite, a gradient) is drawn there.
  const byId = new Map<string, Place>();
  for (const p of every) if (p.node.attrs.id && !byId.has(p.node.attrs.id)) byId.set(p.node.attrs.id, p);
  const pointedAt = (p: Place, look: string, seen: Set<Place>): string[] => {
    const href = p.node.tag === 'a' ? undefined : p.node.attrs.href ?? p.node.attrs['xlink:href'];
    const ids = [...(href?.startsWith('#') ? [href.slice(1)] : []), ...[...look.matchAll(/url\(\s*["']?#([^"')\s]+)/g)].map((m) => m[1])];
    return ids.flatMap((id) => {
      const to = byId.get(id);
      if (!to || own.has(to.node) || seen.has(to)) return [];
      seen.add(to);
      return whole(to, seen);
    });
  };
  /** Everything in a hidden block, whatever hides it. */
  const whole = (p: Place, seen: Set<Place>): string[] => {
    const { decls, attrs } = lines(p);
    used.push(...decls, p.node.attrs.style ?? '');
    const look = [...attrs, ...decls].join('\n');
    return [JSON.stringify([p.node.tag, look, p.node.text]), ...pointedAt(p, look, seen), ...p.kids.flatMap((k) => whole(k, seen)), '/'];
  };
  for (const p of every) {
    const look = own.get(p.node);
    const more = look === undefined ? [] : pointedAt(p, look, new Set());
    if (more.length) own.set(p.node, [look, ...more].join('\n'));
  }
  const drawn = (n: LookNode) => !gone.has(n);
  const runs = (n: LookNode): TextRun[] => {
    const out: TextRun[] = [];
    for (const r of n.text) {
      const at = n.kids.slice(0, r.at).filter(drawn).length;
      const last = out[out.length - 1];
      if (last?.at === at) last.say += ` ${r.say}`; else out.push({ at, say: r.say });
    }
    return out;
  };
  const print = (n: LookNode): unknown[] => [n.tag, own.get(n) ?? '', runs(n).map((r) => [r.at, r.say]), n.kids.filter(drawn).map(print)];
  return {
    drawn,
    own: (n) => own.get(n) ?? '',
    runs,
    page: () => {
      const all = used.join('\n');
      return JSON.stringify([own.get(html.node) ?? '', print(body), sheet.rest, sheet.frames.filter((f) => all.includes(f.name)).map((f) => [f.name, f.text])]);
    },
  };
}
