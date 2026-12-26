/**
 * What a card that shows a whiteboard opens at (plan tasarimi-dogru-ac C6, C10), for every door an
 * agent has (`super open`, `present`): a design flow is its new and changed screens, or the ones the
 * agent named; a plain board is the place it named, else what an agent wrote on it last.
 */
import { designChanges, flowOfBoard, flowScreensOf, resolveScreen, type ChangeSource } from './design-changes.js';
import { MAX_FOCUS_IDS, type BoardFocus, type DesignShown } from './design-shown.js';
import { elementBBox, liveElements } from './ops.js';
import { boardSections, resolveSection } from './sections.js';
import { readLastWrite } from './seen.js';
import { listWhiteboards, readWhiteboard } from './store.js';
import type { WhiteboardElement } from './widgets.js';

export type BoardCard =
  | { ok: true; title?: string; design?: { screens: DesignShown[] }; source?: ChangeSource; focus?: BoardFocus }
  | { ok: false; message: string };

const MAX_NAMED = 40;

/** The ids kept on a card: all of them, or past the cap the ones that hold the outer box and the first. */
function capIds(els: readonly WhiteboardElement[]): string[] {
  if (els.length <= MAX_FOCUS_IDS) return els.map((e) => e.id);
  const boxes = els.map((e) => ({ id: e.id, b: elementBBox(e) }));
  const by = (f: (x: typeof boxes[number]) => number) => boxes.reduce((m, x) => (f(x) < f(m) ? x : m)).id;
  const edge = [by((x) => x.b.x), by((x) => x.b.y), by((x) => -(x.b.x + x.b.w)), by((x) => -(x.b.y + x.b.h))];
  return [...new Set([...edge, ...els.map((e) => e.id)])].slice(0, MAX_FOCUS_IDS);
}

/** Where a plain board opens: the named place, else the last agent write; undefined = the whole board. */
function boardFocus(root: string, slug: string, at: string | undefined): BoardFocus | undefined {
  const { board } = readWhiteboard(root, slug);
  const live = liveElements(board.elements);
  const last = new Set(readLastWrite(root, slug)?.ids ?? []);
  if (at) {
    const one = live.find((e) => e.id === at);
    const ids = new Set(one ? [one.id] : resolveSection(boardSections(board.elements), at, board.elements).ids);
    const named = live.filter((e) => ids.has(e.id));
    return { ids: capIds(named), ...(named.some((e) => last.has(e.id)) ? { changed: true as const } : {}) };
  }
  const wrote = live.filter((e) => last.has(e.id));
  // Nothing recorded, or he wrote it all: the whole board, as before.
  return wrote.length && wrote.length < live.length ? { ids: capIds(wrote), changed: true } : undefined;
}

export async function boardCard(root: string, slug: string, opts: { keys?: readonly string[]; at?: string } = {}): Promise<BoardCard> {
  const keys = [...new Set(opts.keys ?? [])];
  const isFlow = listWhiteboards(root).find((b) => b.slug === slug)?.role === 'flow';
  const flow = isFlow ? await flowOfBoard(root, slug) : null;
  const screens = flow ? flowScreensOf(flow) : [];
  if (flow && screens.length) {
    const have = screens.map((s) => s.key);
    const list = have.slice(0, MAX_NAMED).join(', ') + (have.length > MAX_NAMED ? `, … (${have.length})` : '');
    const unknown = keys.filter((k) => !resolveScreen(flow, k));
    if (unknown.length) return { ok: false, message: `no screen ${unknown.join(', ')} in the design ${slug}: its screens are ${list}` };
    if (opts.at) return { ok: false, message: `${slug} is a design: name its screens (${slug}/<screen>), not a place on its board; its screens are ${list}` };
    const c = await designChanges(root, slug, keys);
    return c ? { ok: true, title: flow.title, design: { screens: c.screens }, source: c.source } : { ok: true };
  }
  if (keys.length) return { ok: false, message: flow ? `the design ${slug} has no screen yet` : `${slug} is not a design with screens: open it by its slug, at a place with --at <element id | tag | section title>` };
  try {
    const focus = boardFocus(root, slug, opts.at);
    return { ok: true, ...(focus ? { focus } : {}) };
  } catch (err) {
    // A named place that is not there is the agent's to correct; an unreadable board draws its own error.
    return opts.at ? { ok: false, message: (err as Error).message } : { ok: true };
  }
}

/** What an open tells the agent about the screens it put in front of the owner. */
export function shownNote(slug: string, screens: readonly DesignShown[], source: ChangeSource | undefined): string {
  const why = source === 'named' ? 'the screens you named'
    : source === 'last' ? 'nothing new since he looked, so the screens he was shown last'
      : 'the screens that are new or changed';
  const names = screens.slice(0, MAX_NAMED).map((s) => `${s.key}${s.mark ? ` (${s.mark})` : ''}`).join(', ');
  return `${slug} opened on ${why}: ${names}${screens.length > MAX_NAMED ? ', …' : ''}. Name exactly what you changed with ${slug}/<screen>`;
}
