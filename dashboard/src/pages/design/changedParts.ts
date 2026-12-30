/**
 * Which places of a changed screen to outline (plan tasarimi-dogru-ac C8): the drawn page before
 * and after, compared as trees. At most six places; more, or a change of the screen's own frame,
 * is a whole new look and outlines nothing. Paths count element children from the page's top;
 * the frame's bridge (`dc-proto-boxes`) answers with their boxes. What counts as a change is the
 * server's own reading (design-look.ts): another variant's hidden block or rule is none.
 */
import { lookOf, type LookNode, type TextRun } from '../../../../src/lib/whiteboards/design-look.js';

/** `attrs`: the element's own look. `flow`: where its text stands among its children.
 * `hidden`: not drawn; it keeps its place in the count and is never compared. */
export interface PartNode { tag: string; attrs: string; text: string; flow?: string; kids: PartNode[]; hidden?: boolean }
/** Element-child indexes from the page's top element down. */
export type PartPath = number[];

export const MAX_CHANGED_PARTS = 6;

/** Drawn as one picture: a change inside is a change of the whole. */
const WHOLE = new Set(['svg', 'picture', 'select', 'video']);
/** Never drawn, and skipped at the page's top by the bridge too. */
const UNDRAWN = new Set(['style', 'script', 'link', 'template']);

export interface DrawnPage { css: readonly string[]; body: string }

/** A page as the tree the comparison reads. */
export function partTree(page: DrawnPage): PartNode {
  const doc = new DOMParser().parseFromString(`<body>${page.body}</body>`, 'text/html');
  const read = (el: Element): LookNode => {
    const text: TextRun[] = [];
    const kids: LookNode[] = [];
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 1) { kids.push(read(n as Element)); continue; }
      const say = n.nodeType === 3 ? (n.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
      if (say) text.push({ at: kids.length, say });
    }
    return { tag: el.tagName.toLowerCase(), attrs: Object.fromEntries(Array.from(el.attributes).map((a) => [a.name.toLowerCase(), a.value])), text, kids };
  };
  return treeOf(read(doc.body), page.css);
}

export function treeOf(body: LookNode, css: readonly string[]): PartNode {
  const look = lookOf(body, css.join('\n'));
  const part = (n: LookNode): PartNode => {
    if (!look.drawn(n)) return { tag: n.tag, attrs: '', text: '', kids: [], hidden: true };
    const runs = look.runs(n);
    return { tag: n.tag, attrs: look.own(n), text: runs.map((r) => r.say).join(' '), flow: runs.map((r) => `${r.at}:${r.say.length}`).join(' '), kids: n.kids.map(part) };
  };
  const top = part(body);
  return { ...top, kids: top.kids.filter((k) => !UNDRAWN.has(k.tag)) };
}

/** Every subtree as one string, once per node. */
function printer(): (n: PartNode) => string {
  const seen = new WeakMap<PartNode, string>();
  const print = (n: PartNode): string => {
    let s = seen.get(n);
    if (s === undefined) {
      s = JSON.stringify([n.tag, n.attrs, n.text, n.flow ?? '', n.kids.filter((k) => !k.hidden).map(print)]);
      seen.set(n, s);
    }
    return s;
  };
  return print;
}

/** The pairs of equal children, in order (longest common subsequence). */
function samePairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const len = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { out.push([i, j]); i += 1; j += 1; } else if (len[i + 1][j] >= len[i][j + 1]) i += 1; else j += 1;
  }
  return out;
}

/** The changed places of `b` against `a`, or none when the whole screen is new work. */
export function diffParts(a: PartNode, b: PartNode): PartPath[] {
  const print = printer();
  const walk = (x: PartNode, y: PartNode, path: PartPath): PartPath[] => {
    if (print(x) === print(y)) return [];
    if (x.tag !== y.tag || x.attrs !== y.attrs || x.text !== y.text || WHOLE.has(y.tag)) return [path];
    const was = x.kids.filter((k) => !k.hidden);
    const now = y.kids.map((k, i) => ({ k, i })).filter((r) => !r.k.hidden);
    const found: PartPath[] = [];
    let changed = 0;
    let i = 0;
    let j = 0;
    for (const [si, sj] of [...samePairs(was.map(print), now.map((r) => print(r.k))), [was.length, now.length] as [number, number]]) {
      // Between two equal children: what stands where, the same kind of thing first.
      const left = was.slice(i, si);
      for (const r of now.slice(j, sj)) {
        const at = left.findIndex((k) => k.tag === r.k.tag && k.attrs === r.k.attrs);
        const old = at >= 0 ? left.splice(at, 1)[0] : undefined;
        found.push(...(old ? walk(old, r.k, [...path, r.i]) : [[...path, r.i]]));
        changed += 1;
      }
      i = si + 1;
      j = sj + 1;
    }
    // Something was only taken away, or its text only moved among its children: the place itself.
    if (!changed) return [path];
    // Every child of a block changed: the block, not a box in each of its lines.
    return now.length >= 2 && changed === now.length ? [path] : found;
  };
  const found = walk(a, b, []);
  // The screen's own frame: the top, down to where it first holds more than one thing.
  let frame = 0;
  for (let n = b; n.kids.length === 1; n = n.kids[0]) frame += 1;
  return found.length > MAX_CHANGED_PARTS || found.some((p) => p.length <= frame) ? [] : found;
}

export function changedParts(before: DrawnPage, after: DrawnPage): PartPath[] {
  return before.body === after.body && before.css.join('\n') === after.css.join('\n') ? [] : diffParts(partTree(before), partTree(after));
}
