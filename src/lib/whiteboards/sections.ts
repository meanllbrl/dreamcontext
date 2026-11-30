import { WhiteboardValidationError } from './errors.js';
import { elementBBox, formatBBox, liveElements, unionBBox, type BBox } from './ops.js';
import { elementTag, widgetPayloadOf, type WhiteboardElement } from './widgets.js';

/**
 * A board's addressable structure: every live element sits in exactly one SECTION, so an agent
 * reads an outline and then only the part it works on, never the whole board.
 *
 * - `tag:<tag>`: every live element carrying that tag (`customData.dcTag`, or `dc.tag` on a
 *   widget). Text bound inside a container follows its container.
 * - `auto:<anchorId>`: an automatic cluster of untagged elements whose boxes come within
 *   {@link CLUSTER_GAP} board px of each other (bound text follows its container, an arrow
 *   joins what it binds, a frame and what it holds are one cluster). Computed on read and
 *   never written: old boards get an outline without being migrated.
 */

/** How close two untagged boxes come before they are one cluster. */
export const CLUSTER_GAP = 120;
/** `show` prints today's full listing up to this many bytes, the outline above it. */
export const SHOW_FULL_MAX = 6 * 1024;
/** The outline's section lines stay under this; the smallest sections fold past it. */
export const OUTLINE_MAX = 4 * 1024;
/** A section title: the largest text in it, cut to this. */
const TITLE_MAX = 60;

export interface BoardSection {
  id: string;
  kind: 'tag' | 'auto';
  tag: string | null;
  title: string;
  count: number;
  pictures: number;
  widgets: number;
  bbox: BBox;
  /** Element ids in board order. */
  ids: string[];
}

/** One line of text: control characters and line breaks become spaces. */
export function oneLine(s: string, max = Infinity): string {
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function textOf(el: WhiteboardElement): string {
  if (el.type !== 'text') return '';
  return typeof el.originalText === 'string' ? el.originalText : typeof el.text === 'string' ? el.text : '';
}

const fontSize = (el: WhiteboardElement): number => (typeof el.fontSize === 'number' ? el.fontSize : 0);

/** The largest-font text among `els` (ties: the top-most, then left-most), one-lined. */
function titleOf(els: readonly WhiteboardElement[]): string {
  let best: WhiteboardElement | null = null;
  for (const el of els) {
    if (!textOf(el).trim()) continue;
    if (!best || fontSize(el) > fontSize(best)
      || (fontSize(el) === fontSize(best) && (elementBBox(el).y < elementBBox(best).y
        || (elementBBox(el).y === elementBBox(best).y && elementBBox(el).x < elementBBox(best).x)))) best = el;
  }
  if (best) return oneLine(textOf(best), TITLE_MAX);
  const dc = els.map(widgetPayloadOf).find((d) => d?.title);
  return dc?.title ? oneLine(dc.title, TITLE_MAX) : '';
}

/** The anchor of an automatic cluster: its top-most then left-most text, else its smallest id. */
function anchorOf(els: readonly WhiteboardElement[]): string {
  const texts = els.filter((e) => e.type === 'text');
  if (texts.length > 0) {
    const top = [...texts].sort((a, b) => elementBBox(a).y - elementBBox(b).y || elementBBox(a).x - elementBBox(b).x || (a.id < b.id ? -1 : 1));
    return top[0].id;
  }
  return [...els].map((e) => e.id).sort()[0];
}

/** The tag an element's section goes by: its own, or (bound text) its container's. */
function effectiveTag(el: WhiteboardElement, byId: Map<string, WhiteboardElement>): string | null {
  const own = elementTag(el);
  if (own) return own;
  if (typeof el.containerId === 'string') {
    const c = byId.get(el.containerId);
    const t = c ? elementTag(c) : undefined;
    if (t) return t;
  }
  return null;
}

function near(a: BBox, b: BBox, gap: number): boolean {
  return a.x - gap < b.x + b.w && b.x - gap < a.x + a.w && a.y - gap < b.y + b.h && b.y - gap < a.y + a.h;
}

/** Untagged elements in clusters (union-find over nearness and bindings). */
function clusters(els: readonly WhiteboardElement[]): WhiteboardElement[][] {
  const idx = new Map(els.map((e, i) => [e.id, i]));
  const parent = els.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const join = (a: number, b: number) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const boxes = els.map(elementBBox);
  // Sorted by left edge: a pair can only be near when their x ranges come within the gap.
  const order = els.map((_, i) => i).sort((a, b) => boxes[a].x - boxes[b].x);
  for (let p = 0; p < order.length; p++) {
    const i = order[p];
    const right = boxes[i].x + boxes[i].w + CLUSTER_GAP;
    for (let q = p + 1; q < order.length && boxes[order[q]].x < right; q++) {
      const j = order[q];
      if (near(boxes[i], boxes[j], CLUSTER_GAP)) join(i, j);
    }
  }
  els.forEach((el, i) => {
    const links = [el.containerId, el.frameId,
      (el.startBinding as { elementId?: unknown } | null | undefined)?.elementId,
      (el.endBinding as { elementId?: unknown } | null | undefined)?.elementId];
    for (const l of links) {
      if (typeof l === 'string' && idx.has(l)) join(i, idx.get(l)!);
    }
  });
  const groups = new Map<number, WhiteboardElement[]>();
  els.forEach((el, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), el]);
  });
  return [...groups.values()];
}

function makeSection(id: string, kind: 'tag' | 'auto', tag: string | null, els: WhiteboardElement[]): BoardSection {
  return {
    id,
    kind,
    tag,
    title: titleOf(els),
    count: els.length,
    pictures: els.filter((e) => e.type === 'image').length,
    widgets: els.filter((e) => widgetPayloadOf(e) !== null && widgetPayloadOf(e) !== undefined).length,
    bbox: unionBBox(els.map(elementBBox))!,
    ids: els.map((e) => e.id),
  };
}

/** Every live element in exactly one section, sections top to bottom then left to right. */
export function boardSections(elements: readonly WhiteboardElement[]): BoardSection[] {
  const live = liveElements(elements);
  const byId = new Map(live.map((e) => [e.id, e]));
  const byTag = new Map<string, WhiteboardElement[]>();
  const untagged: WhiteboardElement[] = [];
  for (const el of live) {
    const t = effectiveTag(el, byId);
    if (t === null) untagged.push(el);
    else byTag.set(t, [...(byTag.get(t) ?? []), el]);
  }
  const out: BoardSection[] = [...byTag.entries()].map(([tag, els]) => makeSection(`tag:${tag}`, 'tag', tag, els));
  for (const c of clusters(untagged)) {
    // Keep board order inside the cluster.
    const set = new Set(c.map((e) => e.id));
    const els = untagged.filter((e) => set.has(e.id));
    out.push(makeSection(`auto:${anchorOf(els)}`, 'auto', null, els));
  }
  return out.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x || (a.id < b.id ? -1 : 1));
}

/** The section holding element `id`, or null. */
export function sectionOf(sections: readonly BoardSection[], id: string): BoardSection | null {
  return sections.find((s) => s.ids.includes(id)) ?? null;
}

function centreDistance(a: BBox, b: BBox): number {
  return Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2));
}

/**
 * Resolve a section reference: `tag:x`, `#x`, bare `x` (a tag), `auto:<id>` (the cluster
 * holding that element now), or a unique title. Anything else is refused listing the ids.
 * `elements` is the board the sections came from (to name the nearest section for an
 * `auto:` anchor that moved into another section or is gone).
 */
export function resolveSection(sections: readonly BoardSection[], ref: string, elements: readonly WhiteboardElement[] = [], opts: { exact?: boolean } = {}): BoardSection {
  const raw = ref.trim();
  const list = () => sections.slice(0, 40).map((s) => s.id).join(', ') + (sections.length > 40 ? `, … ${sections.length - 40} more` : '');
  if (raw.startsWith('auto:')) {
    const anchor = raw.slice(5);
    const exact = sections.find((s) => s.id === raw);
    if (exact) return exact;
    // A read follows the cluster that holds the anchor now; a write (`exact`) never does: that
    // cluster may have merged with what the owner drew since.
    const holder = opts.exact ? null : sectionOf(sections, anchor);
    if (holder && holder.kind === 'auto') return holder;
    const el = liveElements(elements).find((e) => e.id === anchor) ?? elements.find((e) => e.id === anchor);
    if (el && sections.length > 0) {
      const box = elementBBox(el);
      const nearest = [...sections].sort((a, b) => centreDistance(a.bbox, box) - centreDistance(b.bbox, box))[0];
      throw new WhiteboardValidationError(`section '${raw}' no longer resolves on this board; the nearest section is ${nearest.id} "${nearest.title}" @${formatBBox(nearest.bbox)}`);
    }
    throw new WhiteboardValidationError(`no section '${raw}' on this board (sections: ${list() || 'none'})`);
  }
  const tag = raw.startsWith('tag:') ? raw.slice(4) : raw.startsWith('#') ? raw.slice(1) : raw;
  const byTag = sections.find((s) => s.kind === 'tag' && s.tag === tag);
  if (byTag) return byTag;
  const byTitle = sections.filter((s) => s.title && s.title === raw);
  if (byTitle.length === 1) return byTitle[0];
  throw new WhiteboardValidationError(`no section '${raw}' on this board (sections: ${list() || 'none'})`);
}

/** One outline line: `<id> "<title>" N elements @x,y,w,h` with pictures and widgets counted. */
export function outlineLine(s: BoardSection): string {
  const extra = [s.pictures ? `${s.pictures} picture${s.pictures === 1 ? '' : 's'}` : '', s.widgets ? `${s.widgets} widget${s.widgets === 1 ? '' : 's'}` : '']
    .filter(Boolean).join(', ');
  const box = { x: Math.round(s.bbox.x), y: Math.round(s.bbox.y), w: Math.round(s.bbox.w), h: Math.round(s.bbox.h) };
  return `${s.id} "${s.title}" ${s.count} element${s.count === 1 ? '' : 's'}${extra ? ` (${extra})` : ''} @${formatBBox(box)}`;
}

/**
 * The outline's section lines, each indented by `indent`, bounded by {@link OUTLINE_MAX}: when
 * they would pass it, the smallest sections fold into one "N more sections (ids: …)" line.
 * Returns the lines and the sections they list in full.
 */
export function outlineLines(sections: readonly BoardSection[], indent = '  ', max = OUTLINE_MAX): { lines: string[]; listed: BoardSection[]; folded: BoardSection[] } {
  const all = sections.map((s) => ({ s, line: `${indent}${outlineLine(s)}` }));
  const bytes = (rows: { line: string }[]) => rows.reduce((n, r) => n + Buffer.byteLength(r.line) + 1, 0);
  if (bytes(all) <= max) return { lines: all.map((r) => r.line), listed: [...sections], folded: [] };
  // Drop the smallest sections until the kept lines plus the fold line fit.
  const bySize = [...all].sort((a, b) => a.s.count - b.s.count);
  const folded: BoardSection[] = [];
  let kept = all;
  const foldLine = (f: BoardSection[]) => {
    const ids = f.map((s) => s.id);
    let shown = ids.join(', ');
    if (shown.length > 600) shown = `${shown.slice(0, 600).replace(/,[^,]*$/, '')}, …`;
    return `${indent}${f.length} more section${f.length === 1 ? '' : 's'}, ${f.reduce((n, s) => n + s.count, 0)} elements (ids: ${shown})`;
  };
  while (kept.length > 0 && bytes(kept) + Buffer.byteLength(foldLine(folded)) + 1 > max) {
    const drop = bySize.shift()!;
    folded.push(drop.s);
    kept = kept.filter((r) => r !== drop);
  }
  return { lines: [...kept.map((r) => r.line), foldLine(folded)], listed: kept.map((r) => r.s), folded };
}

// ─── section views ─────────────────────────────────────────────────────────

/** Where a mockup picture's screen source is stored (`customData.dcMockup`, written by `whiteboard mockup`). */
export interface MockupMeta {
  src: string;
  width: number;
}

/** The mockup record a picture carries, when it is well formed (its path is checked again before any use). */
export function mockupOf(el: { customData?: unknown }): MockupMeta | null {
  const cd = el.customData as Record<string, unknown> | undefined;
  const m = cd?.dcMockup as Record<string, unknown> | undefined;
  if (!m || typeof m !== 'object' || typeof m.src !== 'string' || typeof m.width !== 'number') return null;
  return { src: m.src, width: m.width };
}

const SHAPE_WORD: Record<string, string> = { rectangle: 'rect', image: 'pic', embeddable: 'widget' };
/** How much of a text's first line a section listing shows (`show <b> <id> --full` has it all). */
export const SECTION_LABEL_MAX = 40;
/** Up to this many unlabelled shapes of one kind are listed by id; more are counted (their ids: `--json`). */
export const SECTION_BARE_IDS_MAX = 6;

function roundBox(b: BBox): string {
  return formatBBox({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) });
}

/**
 * A section as compact text, for an agent to work on it: the header line, then one line per
 * element that says something (text, pictures with their file and mockup source, widgets),
 * then the unlabelled shapes by type with their ids (their boxes: `show <b> <id>`).
 */
export function sectionText(
  slug: string,
  s: BoardSection,
  elements: readonly WhiteboardElement[],
  picturePath: (fileId: string) => string | null,
  indent = '  ',
): string[] {
  const set = new Set(s.ids);
  const els = liveElements(elements).filter((e) => set.has(e.id));
  const lines = [`${outlineLine(s)}`];
  const bare = new Map<string, string[]>();
  const boundText = new Map<string, string>();
  for (const el of els) {
    if (el.type === 'text' && typeof el.containerId === 'string' && set.has(el.containerId)) boundText.set(el.containerId, el.id);
  }
  const shownText = new Set<string>(boundText.values());
  for (const el of els) {
    if (shownText.has(el.id)) continue;
    const box = `@${roundBox(elementBBox(el))}`;
    const tag = elementTag(el);
    const foreignTag = tag && tag !== s.tag ? ` #${tag}` : '';
    const dc = widgetPayloadOf(el);
    if (dc) {
      const label = oneLine(dc.title ?? dc.markdown ?? dc.url ?? '', SECTION_LABEL_MAX);
      lines.push(`${indent}${el.id} ${dc.kind}${dc.ref ? `:${dc.ref}` : ''}${label ? ` "${label}"` : ''}${foreignTag} ${box}`);
      continue;
    }
    if (el.type === 'text') {
      lines.push(`${indent}${el.id} "${oneLine(textOf(el), SECTION_LABEL_MAX)}"${foreignTag} ${box}`);
      continue;
    }
    if (el.type === 'image') {
      const file = typeof el.fileId === 'string' ? picturePath(el.fileId) : null;
      const m = mockupOf(el);
      lines.push(`${indent}${el.id} pic ${file ?? '(file missing)'}${m ? ` mockup:${m.src}` : ''}${foreignTag} ${box}`);
      continue;
    }
    const label = boundText.get(el.id);
    if (label) {
      const t = els.find((e) => e.id === label)!;
      lines.push(`${indent}${el.id} ${SHAPE_WORD[el.type] ?? el.type} "${oneLine(textOf(t), SECTION_LABEL_MAX)}" (text ${label})${foreignTag} ${box}`);
      continue;
    }
    const word = SHAPE_WORD[el.type] ?? el.type;
    bare.set(word, [...(bare.get(word) ?? []), el.id]);
  }
  for (const [word, ids] of bare) {
    const many = `${ids.length} ${word}${ids.length === 1 ? '' : 's'} without text`;
    lines.push(ids.length <= SECTION_BARE_IDS_MAX ? `${indent}${many}: ${ids.join(' ')}` : `${indent}${many} (ids: show ${slug} --section ${s.id} --json)`);
  }
  return lines;
}
