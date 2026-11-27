/**
 * The board's composer (whiteboard Tur 3, owner 2026-11-24): the Chat composer itself, and every
 * element the owner selects on the canvas drops a chip into its text ("her element seçtiğimde o
 * chip düşmeli"). The pure half: what a chip carries, which chip is which element, and which
 * selection changes add a chip (a chip stays until the owner takes it off).
 *
 * A chip is an About ref (composerScratch): it wears the Chat's slot colour by its order, the same
 * target twice flashes the chip already there (`insertRef`), and the message carries its block
 * before the words written after it (`composeOutgoing`).
 */
import { BOARD_ELEMENT_RE, BOARD_GROUP_RE, boardGroupItems, parseRefTokens, refTokenId } from '../sleepy/chat/composerRefs';
import type { Attachment } from '../sleepy/chat/composerScratch';

/** How many colour slots the Chat's chips have (`--ref-slot-1` … `--ref-slot-5`). */
export const REF_SLOTS = 5;

/** One selected unit, as its chip names it. */
export interface ElementChip {
  id: string;
  /** The element's kind as a word ("Rectangle", "Note"). */
  kind: string;
  /** What the chip reads: the element's own text, else its kind. */
  label: string;
}

/** The minimum of an Excalidraw element this file reads. */
export interface ChipElement {
  id: string;
  type: string;
  isDeleted?: boolean;
  text?: string;
  containerId?: string | null;
  x?: number; y?: number; width?: number; height?: number;
  customData?: { dc?: { kind?: string; title?: string; text?: string } } | null;
}

const KIND_WORDS: Record<string, string> = {
  rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', arrow: 'Arrow', line: 'Line',
  freedraw: 'Drawing', text: 'Text', image: 'Image', frame: 'Frame', embeddable: 'Card',
};

const WIDGET_WORDS: Record<string, string> = {
  note: 'Note', todo: 'To-do', task: 'Task', insight: 'Insight', knowledge: 'Page', html: 'HTML',
  web: 'Web embed', wiki: 'Wiki', agent: 'Agent', 'lab-card': 'Lab card', board: 'Board link',
};

/** One line, trimmed: what a chip may show of an element's text. */
function oneLine(s: string | undefined | null): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** `t` lies wholly within `s` (scene boxes; a pixel of slack for rounding). */
function inside(t: ChipElement, s: ChipElement): boolean {
  const [tx, ty, tw, th] = [t.x ?? 0, t.y ?? 0, t.width ?? 0, t.height ?? 0];
  const [sx, sy, sw, sh] = [s.x ?? 0, s.y ?? 0, s.width ?? 0, s.height ?? 0];
  return tw > 0 && sw > 0 && tx >= sx - 1 && ty >= sy - 1 && tx + tw <= sx + sw + 1 && ty + th <= sy + sh + 1;
}

/** The chip for one selected unit: its text (a shape's bound label, a text element, a card's
 *  title), else its kind. */
export function chipFor(id: string, elements: readonly ChipElement[]): ElementChip | null {
  const el = elements.find((e) => e.id === id && !e.isDeleted);
  if (!el) return null;
  const dc = el.customData?.dc;
  const kind = el.type === 'embeddable' && dc?.kind ? (WIDGET_WORDS[dc.kind] ?? 'Card') : (KIND_WORDS[el.type] ?? 'Shape');
  let text = '';
  if (el.type === 'text') text = oneLine(el.text);
  else if (el.type === 'embeddable') text = oneLine(dc?.title) || oneLine(dc?.text).replace(/^#+\s*/, '');
  else {
    const bound = elements.find((e) => !e.isDeleted && e.type === 'text' && e.containerId === el.id)
      // A drawn flow's step words are a free text lying inside the shape, not bound to it.
      ?? (el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond' ? elements.find((e) => !e.isDeleted && e.type === 'text' && !e.containerId && inside(e, el)) : undefined);
    text = oneLine(bound?.text);
  }
  return { id, kind, label: text ? text.slice(0, 60) : kind };
}

/** A drawn flow's step words are a free text lying inside its shape, and the shape's chip already
 *  reads them: of several elements picked together, that text is not a second item. */
export function foldInnerText(ids: readonly string[], elements: readonly ChipElement[]): string[] {
  const picked = ids.map((id) => elements.find((e) => e.id === id && !e.isDeleted)).filter((e): e is ChipElement => !!e);
  const shapes = picked.filter((e) => e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond');
  return picked
    .filter((e) => !(e.type === 'text' && !e.containerId && shapes.some((sh) => inside(e, sh))))
    .map((e) => e.id);
}

/** The block a chip's message part opens with. Never empty: an About without text is no ref. */
export function elementRefText(board: string, chip: ElementChip): string {
  const label = chip.label.replace(/"/g, "'");
  return `[Board element ${chip.id} on ${board}: ${chip.kind} "${label}"]`;
}

/** The block ONE chip carries for several elements picked together (a box drag, shift, a group):
 *  every id with its words, so the agent loses nothing, and the count as the chip's own label. */
export function groupRefText(board: string, chips: readonly ElementChip[], name: string): string {
  const clean = (x: string) => x.replace(/["\[\]]/g, "'").replace(/;/g, ',');
  const items = chips.map((c) => `${c.id}=${clean(c.label)}`).join('; ');
  return `[Board elements on ${board}: ${items} "${clean(name)}"]`;
}

/** The elements a staged chip names on this board: one for an element chip, all of them for a
 *  group chip, none for another ref or another board. */
export function elementIdsOf(att: Pick<Attachment, 'kind' | 'text'>, board: string): string[] {
  if (att.kind !== 'about') return [];
  const one = elementIdOf(att, board);
  if (one) return [one];
  const g = BOARD_GROUP_RE.exec(att.text ?? '');
  return g && g[1] === board ? (boardGroupItems(att.text ?? '') ?? []).map((x) => x.id) : [];
}

/** The element a staged chip names on this board, or null (another ref, another board). */
export function elementIdOf(att: Pick<Attachment, 'kind' | 'text'>, board: string): string | null {
  if (att.kind !== 'about') return null;
  const m = BOARD_ELEMENT_RE.exec(att.text ?? '');
  return m && m[2] === board ? m[1] : null;
}

/** The element chips in the order their tokens stand in the draft (pending ones last, in the
 *  order they were staged): each one's slot is its place in this list. */
export function chipOrder(draft: string, staged: readonly Attachment[], board: string): { id: string; ids: string[]; att: Attachment }[] {
  const mine = staged
    .map((att) => ({ att, ids: elementIdsOf(att, board) }))
    .filter((x) => x.ids.length > 0)
    .map((x) => ({ att: x.att, ids: x.ids, id: x.ids[0] }));
  // Every About chip takes a slot by its place among all of them (the Chat's rule), so an element
  // chip after a reply chip wears the second colour, as it does in the text.
  const tokenIds = parseRefTokens(draft).map((t) => t.id);
  const placed = mine.filter((x) => !x.att.pending && tokenIds.includes(refTokenId(x.att)));
  placed.sort((a, b) => tokenIds.indexOf(refTokenId(a.att)) - tokenIds.indexOf(refTokenId(b.att)));
  // Staged but its token not in the draft this host holds yet (the composer marks a chip placed
  // a moment before it hands the new draft back): it keeps its place, after the placed ones.
  const waiting = mine.filter((x) => !placed.includes(x));
  return [...placed, ...waiting];
}

/** The 1-based colour slot of the k-th chip (k from 0). */
export function slotOf(k: number): number {
  return (k % REF_SLOTS) + 1;
}

/** The elements chipped in the box for this board, in staged order, once each. */
export function chippedIds(staged: readonly Pick<Attachment, 'kind' | 'text'>[], board: string): string[] {
  const out: string[] = [];
  for (const att of staged) {
    for (const id of elementIdsOf(att, board)) if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** What a send is about: the chipped elements, then every id of the canvas's FULL live selection
 *  (never a capped list). A chip outlives the selection, so the selection alone would leave a
 *  chipped element out of the quick edit's scope and the Super's selection tail. The canvas
 *  applies this (`sendTargets`), the one place both are built. */
export function sendIds(chipped: readonly string[], selected: readonly string[]): string[] {
  const out = [...new Set(chipped)];
  for (const id of selected) if (!out.includes(id)) out.push(id);
  return out;
}

/** The elements a selection change drops a chip for: the newly selected ones, in the new
 *  selection's order. Nothing here takes a chip off (owner 26 Nov video, "ikinci görseli seçtim
 *  birinci gitti"): clicking a second element replaces the canvas selection, yet the first chip is
 *  part of what he wrote; only its ✕ or Backspace in the words removes it. */
export function newlySelected(prev: readonly string[], next: readonly string[]): string[] {
  const p = new Set(prev);
  return next.filter((id) => !p.has(id));
}
