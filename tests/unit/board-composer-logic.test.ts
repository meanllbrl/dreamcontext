/**
 * The board's composer (whiteboard Tur 3): every element selected on the canvas drops a chip into
 * the Chat composer's words. The pure half: what a chip reads and carries, its order and colour
 * slot, and which selection changes add a chip (none takes one off).
 */
import { describe, it, expect } from 'vitest';
import {
  chipFor, chipOrder, chippedIds, elementIdOf, elementIdsOf, foldInnerText, elementRefText, groupRefText, newlySelected, sendIds, slotOf, type ChipElement,
} from '../../dashboard/src/components/whiteboard/boardComposerLogic.js';
import { boardGroupItems, refKey, refToken } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import type { Attachment } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';

const box = (id: string, type: string, x: number, y: number, w: number, h: number, extra: Partial<ChipElement> = {}): ChipElement =>
  ({ id, type, x, y, width: w, height: h, ...extra });

describe('chipFor: the element text, else its kind', () => {
  const els: ChipElement[] = [
    box('r1', 'rectangle', 0, 0, 200, 80),
    box('t1', 'text', 10, 10, 100, 20, { text: 'Paid  plan', containerId: 'r1' }),
    box('r2', 'rectangle', 300, 0, 200, 80),
    box('t2', 'text', 320, 20, 100, 20, { text: 'First receipt' }),
    box('r3', 'ellipse', 600, 0, 80, 80),
    box('w1', 'embeddable', 0, 200, 300, 200, { customData: { dc: { kind: 'note', text: '## Pricing idea\nTry it' } } }),
    box('gone', 'rectangle', 0, 0, 10, 10, { isDeleted: true }),
  ];
  it('a bound label, folded to one line', () => {
    expect(chipFor('r1', els)).toEqual({ id: 'r1', kind: 'Rectangle', label: 'Paid plan' });
  });
  it('a drawn flow step: the free text lying inside the shape', () => {
    expect(chipFor('r2', els)?.label).toBe('First receipt');
  });
  it('no text: the kind', () => {
    expect(chipFor('r3', els)).toEqual({ id: 'r3', kind: 'Ellipse', label: 'Ellipse' });
  });
  it('a card: its title, else its text without the heading marks', () => {
    expect(chipFor('w1', els)).toEqual({ id: 'w1', kind: 'Note', label: 'Pricing idea Try it' });
  });
  it('a deleted or unknown element has no chip', () => {
    expect(chipFor('gone', els)).toBeNull();
    expect(chipFor('nope', els)).toBeNull();
  });
});

describe('the chip block and its key', () => {
  const chip = { id: 'r1', kind: 'Rectangle', label: 'Say "hi"' };
  it('names the element and the board; a quote in the label cannot end it', () => {
    const text = elementRefText('launch-plan', chip);
    expect(text).toBe('[Board element r1 on launch-plan: Rectangle "Say \'hi\'"]');
    expect(elementIdOf({ kind: 'about', text }, 'launch-plan')).toBe('r1');
    expect(elementIdOf({ kind: 'about', text }, 'other-board')).toBeNull();
    expect(elementIdOf({ kind: 'image', text }, 'launch-plan')).toBeNull();
  });
  it('the same element twice is one target (the composer flashes the chip already there)', () => {
    const a = refKey({ text: elementRefText('b', chip) });
    const b = refKey({ text: elementRefText('b', { ...chip, label: 'renamed' }) });
    expect(a).toBe('el:b/r1');
    expect(b).toBe(a);
  });
});

describe('order and colour', () => {
  const att = (id: string, el: string, pending = false): Attachment =>
    ({ id, kind: 'about', name: el, text: elementRefText('b', { id: el, kind: 'Rectangle', label: el }), pending });
  it('placed chips by their place in the words, then the ones not in the words yet', () => {
    const a = att('att-1', 'x');
    const b = att('att-2', 'y');
    const c = att('att-3', 'z');
    const draft = `${refToken(b)} then ${refToken(a)} words`;
    expect(chipOrder(draft, [a, b, c], 'b').map((x) => x.id)).toEqual(['y', 'x', 'z']);
  });
  it('slots cycle through the five chip colours', () => {
    expect([0, 1, 4, 5, 6].map(slotOf)).toEqual([1, 2, 5, 1, 2]);
  });
});

describe('selection changes', () => {
  it('the newly selected, in the new order', () => {
    expect(newlySelected(['a', 'b'], ['b', 'c', 'd'])).toEqual(['c', 'd']);
    expect(newlySelected([], [])).toEqual([]);
  });
  it('a send is about every chipped element plus the live selection (review r1)', () => {
    const chip = (id: string, board = 'b'): Pick<Attachment, 'kind' | 'text'> => ({ kind: 'about', text: `[Board element ${id} on ${board}: Image "Image"]` });
    // The video: picture 1 chipped, then a click on picture 2 (selection [p2], two chips).
    expect(sendIds(chippedIds([chip('p1'), chip('p2')], 'b'), ['p2'])).toEqual(['p1', 'p2']);
    // Selected but not chipped yet still counts; another board's chip and a non-element ref do not.
    expect(sendIds(chippedIds([chip('p1'), chip('x', 'other'), { kind: 'about', text: 'a reply' }], 'b'), ['p3'])).toEqual(['p1', 'p3']);
    expect(sendIds([], [])).toEqual([]);
  });
  it('a large live selection reaches the send whole, never capped (review r2)', () => {
    const many = Array.from({ length: 40 }, (_, i) => `e${i}`);
    expect(sendIds(['p1'], many)).toEqual(['p1', ...many]);
  });
  it('a second picture clicked adds its chip and takes none off (owner video 26 Nov)', () => {
    // Click picture 1, then picture 2: Excalidraw's selection goes [p1] -> [p2].
    expect(newlySelected(['p1'], ['p2'])).toEqual(['p2']);
    // A click on empty canvas adds nothing (and removes nothing: there is no removal to return).
    expect(newlySelected(['p2'], [])).toEqual([]);
  });
});

describe('one chip for several elements picked together', () => {
  const chips = [
    { id: 'a1', kind: 'Rectangle', label: 'ABD (Teksas)' },
    { id: 'b2', kind: 'Text', label: 'Say "hi"; [x]' },
    { id: 'c3', kind: 'Image', label: 'Image' },
  ];
  const text = groupRefText('t004', chips, '3 shapes');
  it('carries every id with its words, and the count as its label', () => {
    expect(text).toBe("[Board elements on t004: a1=ABD (Teksas); b2=Say 'hi', 'x'; c3=Image \"3 shapes\"]");
  });
  it('reads back as the same elements, in order, on its own board only', () => {
    const att = { kind: 'about' as const, text };
    expect(elementIdsOf(att, 't004')).toEqual(['a1', 'b2', 'c3']);
    expect(elementIdsOf(att, 'other')).toEqual([]);
    expect(boardGroupItems(text)?.map((x) => x.id)).toEqual(['a1', 'b2', 'c3']);
    expect(elementIdsOf({ kind: 'about', text: elementRefText('t004', chips[0]) }, 't004')).toEqual(['a1']);
  });
  it('the same group twice is one target, a different group is another', () => {
    expect(refKey({ text })).toBe(refKey({ text: groupRefText('t004', [...chips].reverse(), 'x') }));
    expect(refKey({ text })).not.toBe(refKey({ text: groupRefText('t004', chips.slice(0, 2), '2') }));
  });
  it('is one chip in the order and the send scope carries all its ids', () => {
    const att = { id: 'k1', kind: 'about', name: '3 shapes', text } as Attachment;
    expect(chippedIds([att], 't004')).toEqual(['a1', 'b2', 'c3']);
    expect(chipOrder('', [att], 't004').map((x) => x.ids)).toEqual([['a1', 'b2', 'c3']]);
  });
});

describe('a drawn step is one shape, not a shape and its words', () => {
  const els: ChipElement[] = [
    box('r1', 'rectangle', 0, 0, 200, 80),
    box('t1', 'text', 10, 10, 100, 20, { text: 'Step' }),
    box('t2', 'text', 400, 10, 100, 20, { text: 'Lone note' }),
    box('t3', 'text', 20, 20, 50, 10, { text: 'Bound', containerId: 'r1' }),
  ];
  it('drops a free text lying inside a picked shape; keeps a lone text and a bound one', () => {
    expect(foldInnerText(['r1', 't1', 't2', 't3'], els)).toEqual(['r1', 't2', 't3']);
    expect(foldInnerText(['t1', 't2'], els)).toEqual(['t1', 't2']);
  });
});
