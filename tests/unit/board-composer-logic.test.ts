/**
 * The board's composer (whiteboard Tur 3): every element selected on the canvas drops a chip into
 * the Chat composer's words. The pure half: what a chip reads and carries, its order and colour
 * slot, and how a selection change maps to chips added and taken off.
 */
import { describe, it, expect } from 'vitest';
import {
  chipFor, chipOrder, elementIdOf, elementRefText, selectionDiff, slotOf, withoutToken, type ChipElement,
} from '../../dashboard/src/components/whiteboard/boardComposerLogic.js';
import { refKey, refToken, refTokenId } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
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
  it('added in the new order, removed from the old', () => {
    expect(selectionDiff(['a', 'b'], ['b', 'c', 'd'])).toEqual({ added: ['c', 'd'], removed: ['a'] });
    expect(selectionDiff([], [])).toEqual({ added: [], removed: [] });
  });
  it('taking a chip off the words removes its token and the one space after it', () => {
    const a: Attachment = { id: 'att-7', kind: 'about', name: 'x', text: '[Board element x on b: Rectangle "x"]' };
    const draft = `${refToken(a)} make it orange`;
    expect(withoutToken(draft, refTokenId(a))).toBe('make it orange');
    expect(withoutToken('plain', refTokenId(a))).toBe('plain');
  });
});
