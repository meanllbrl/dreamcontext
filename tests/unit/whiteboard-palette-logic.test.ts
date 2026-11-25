/**
 * Whiteboard Tur 2 §R3 (W4): the Add palette's search, the pasted-link card, the to-do line
 * helpers, a comment started from a card's bar, and the new Board link card's ref check.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DESKTOP_GROUPS, PHONE_GROUPS, hitKey, linkPayload, looksLikeUrl, searchPalette, stepActive,
  type SearchSources, type Tile,
} from '../../dashboard/src/components/whiteboard/paletteLogic';
import {
  insertTodoItemAfter, moveTodoItem, removeTodoItem, editTodoItem,
} from '../../dashboard/src/components/whiteboard/widgetModel';
import { placeOnElement } from '../../dashboard/src/components/whiteboard/commentsLogic';
import { freeSpot } from '../../dashboard/src/components/whiteboard/widgetSize';
import { widgetPayloadFor, widgetRefExists } from '../../src/lib/whiteboards/widget-add.js';
import type { WidgetPayload } from '../../dashboard/src/lib/whiteboardWidgets';

const EMPTY: SearchSources = { boards: [], pages: [], tasks: [], insights: [] };
const en = { phone: false, tileLabel: (t: Tile) => t.label };

describe('palette groups', () => {
  it('desktop has Basics, From this project, Advanced; phone has a Review row with Comment', () => {
    expect(DESKTOP_GROUPS.map((g) => g.group)).toEqual(['basics', 'project', 'advanced']);
    expect(PHONE_GROUPS.find((g) => g.group === 'review')?.tiles.map((t) => t.id)).toEqual(['comment']);
    expect(DESKTOP_GROUPS.flatMap((g) => g.tiles).some((t) => t.id === 'comment')).toBe(false);
  });
});

describe('searchPalette', () => {
  it('an empty query finds nothing (the grid shows)', () => {
    expect(searchPalette('  ', EMPTY, en).flat).toEqual([]);
  });

  it('a single typed letter puts its tile first', () => {
    const r = searchPalette('b', EMPTY, en);
    expect(r.sections[0].section).toBe('add');
    expect(r.flat[0]).toMatchObject({ kind: 'tile', tile: { id: 'board' } });
    expect(searchPalette('t', EMPTY, en).flat[0]).toMatchObject({ kind: 'tile', tile: { id: 'todo' } });
  });

  it('finds boards, pages, tasks and insights, in that order, then Note starting with', () => {
    const src: SearchSources = {
      boards: [{ slug: 'pricing-map', name: 'Pricing map', group: 'designs' }],
      pages: [{ ref: 'pricing-notes', title: 'Pricing notes', where: 'Knowledge' }],
      tasks: [{ slug: 'fix-pricing', title: 'Fix pricing', status: 'todo' }],
      insights: [{ slug: 'mrr', title: 'Pricing MRR' }],
    };
    const r = searchPalette('pri', src, en);
    expect(r.sections.map((s) => s.section)).toEqual(['boards', 'pages', 'work', 'create']);
    expect(r.flat.map(hitKey)).toEqual(['board:pricing-map', 'page:pricing-notes', 'task:fix-pricing', 'insight:mrr', 'note']);
  });

  it('matches without accents and in the translated label', () => {
    const tr = { phone: false, tileLabel: (t: Tile) => (t.id === 'todo' ? 'Yapılacaklar' : t.label) };
    expect(searchPalette('yapila', EMPTY, tr).flat[0]).toMatchObject({ kind: 'tile', tile: { id: 'todo' } });
    expect(searchPalette('todo', EMPTY, tr).flat[0]).toMatchObject({ kind: 'tile', tile: { id: 'todo' } });
  });

  it('a web address gives only Embed and Link card rows', () => {
    const r = searchPalette('example.com/a', EMPTY, en);
    expect(r.sections.map((s) => s.section)).toEqual(['link']);
    expect(r.flat).toEqual([
      { kind: 'link', url: 'https://example.com/a', as: 'embed' },
      { kind: 'link', url: 'https://example.com/a', as: 'card' },
    ]);
  });

  it('has no count cap', () => {
    const boards = Array.from({ length: 80 }, (_, i) => ({ slug: `plan-${i}`, name: `Plan ${i}` }));
    expect(searchPalette('plan', { ...EMPTY, boards }, en).sections.find((s) => s.section === 'boards')?.hits).toHaveLength(80);
  });
});

describe('looksLikeUrl', () => {
  it('takes http(s) and bare hosts, never words or spaced text', () => {
    expect(looksLikeUrl('https://a.io/x')).toBe('https://a.io/x');
    expect(looksLikeUrl('www.a.io')).toBe('https://www.a.io');
    expect(looksLikeUrl('http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(looksLikeUrl('pricing')).toBeNull();
    expect(looksLikeUrl('a.io b')).toBeNull();
  });
});

describe('stepActive', () => {
  it('wraps, and steps onto the first or last from none', () => {
    expect(stepActive(-1, 3, 1)).toBe(0);
    expect(stepActive(-1, 3, -1)).toBe(2);
    expect(stepActive(2, 3, 1)).toBe(0);
    expect(stepActive(0, 3, -1)).toBe(2);
    expect(stepActive(0, 0, 1)).toBe(-1);
  });
});

describe('linkPayload', () => {
  it('Embed is a web card for an address a card may show', () => {
    expect(linkPayload('https://example.com/a', 'embed', null)).toMatchObject({ kind: 'web', url: 'https://example.com/a' });
  });

  it('Embed falls back to a link card when refused; Link card is a small note with one link', () => {
    const refused = linkPayload('ftp://example.com/a', 'embed', null);
    expect(refused).toMatchObject({ kind: 'note', size: 's' });
    const card = linkPayload('https://example.com/a b(c)', 'card', null);
    expect(card).toMatchObject({ kind: 'note', title: 'example.com', size: 's' });
    expect(card.markdown).toBe('[https://example.com/a b(c)](https://example.com/a%20b%28c%29)');
  });
});

describe('to-do lines', () => {
  const p = (): WidgetPayload => ({
    v: 1, kind: 'todo', items: [
      { id: 'a', text: 'one', done: false }, { id: 'b', text: 'two', done: true }, { id: 'c', text: 'three', done: false },
    ],
  });
  it('Enter inserts an empty line right below, or at the end for an unknown id', () => {
    expect(insertTodoItemAfter(p(), 'a', 'n').items?.map((i) => i.id)).toEqual(['a', 'n', 'b', 'c']);
    expect(insertTodoItemAfter(p(), 'zz', 'n').items?.map((i) => i.id)).toEqual(['a', 'b', 'c', 'n']);
  });
  it('drag moves a line (clamped), Backspace on an empty line removes it, edits keep the words', () => {
    expect(moveTodoItem(p(), 'c', 0).items?.map((i) => i.id)).toEqual(['c', 'a', 'b']);
    expect(moveTodoItem(p(), 'a', 99).items?.map((i) => i.id)).toEqual(['b', 'c', 'a']);
    expect(moveTodoItem(p(), 'zz', 0)).toEqual(p());
    expect(removeTodoItem(p(), 'b').items?.map((i) => i.id)).toEqual(['a', 'c']);
    expect(editTodoItem(p(), 'a', '').items?.[0].text).toBe('');
  });
  it('never mutates the payload it was given', () => {
    const before = p();
    insertTodoItemAfter(before, 'a', 'n');
    moveTodoItem(before, 'c', 0);
    removeTodoItem(before, 'a');
    expect(before).toEqual(p());
  });
});

describe('placeOnElement', () => {
  it('pins at the card top-right, riding on it; a deleted or unknown card gives null', () => {
    const els = [
      { id: 'k', x: 100, y: 50, width: 200, height: 120 },
      { id: 'gone', x: 0, y: 0, width: 10, height: 10, isDeleted: true },
    ];
    expect(placeOnElement(els, 'k')).toEqual({ x: 300, y: 50, elementId: 'k', ox: 200, oy: 0 });
    expect(placeOnElement(els, 'gone')).toBeNull();
    expect(placeOnElement(els, 'nope')).toBeNull();
  });
});

describe('Board link card ref', () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-pal-')));
    mkdirSync(join(root, 'whiteboards', 'plan'), { recursive: true });
    writeFileSync(join(root, 'whiteboards', 'plan', 'plan.excalidraw.md'), '# plan\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('a board ref exists only when the board file is there', () => {
    expect(widgetRefExists(root, 'board', 'plan')).toBe(true);
    expect(widgetRefExists(root, 'board', 'other')).toBe(false);
    expect(widgetRefExists(root, 'board', '../plan')).toBe(false);
    symlinkSync(join(root, 'whiteboards', 'plan'), join(root, 'whiteboards', 'linked'));
    expect(widgetRefExists(root, 'board', 'linked')).toBe(false);
  });

  it('a board card needs a valid ref', () => {
    expect(() => widgetPayloadFor(root, 'board', {})).toThrow(/--ref <board-slug>/);
    expect(() => widgetPayloadFor(root, 'board', { ref: 'Bad Slug!' })).toThrow(/invalid ref/);
    expect(widgetPayloadFor(root, 'board', { ref: 'plan' }).ref).toBe('plan');
  });
});

describe('freeSpot: a new card never covers another', () => {
  const box = { x: 0, y: 0, width: 200, height: 100 };
  it('keeps the place when nothing is under it', () => {
    expect(freeSpot(box, [{ x: 400, y: 400, width: 50, height: 50 }])).toEqual(box);
  });
  it('moves to the nearest free spot, clear of every element by the gap', () => {
    const others = [{ x: -50, y: -20, width: 300, height: 150 }, { x: 300, y: -20, width: 200, height: 150 }];
    const p = freeSpot(box, others);
    expect(p.width).toBe(200);
    for (const o of others) {
      const apart = p.x >= o.x + o.width + 16 || o.x >= p.x + p.width + 16 || p.y >= o.y + o.height + 16 || o.y >= p.y + p.height + 24;
      expect(apart).toBe(true);
    }
    expect(Math.hypot(p.x, p.y)).toBeLessThan(600);
  });
  it('finds room on a crowded board', () => {
    const grid = Array.from({ length: 100 }, (_, i) => ({ x: (i % 10) * 150 - 700, y: Math.floor(i / 10) * 150 - 700, width: 140, height: 140 }));
    const p = freeSpot(box, grid);
    expect(grid.every((o) => p.x >= o.x + o.width + 16 || o.x >= p.x + p.width + 16 || p.y >= o.y + o.height + 16 || o.y >= p.y + p.height + 16)).toBe(true);
  });
});

describe('freeSpot prefers the visible board', () => {
  it('takes a free spot on screen over a nearer one off screen', () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };
    const blocker = [{ x: -10, y: -10, width: 120, height: 120 }];
    const view = { x: 0, y: 0, width: 800, height: 800 };
    const p = freeSpot(box, blocker, view);
    expect(p.x >= 0 && p.y >= 0 && p.x + 100 <= 800 && p.y + 100 <= 800).toBe(true);
  });
  it('goes off screen only when the screen is full', () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };
    const p = freeSpot(box, [{ x: -10, y: -10, width: 300, height: 300 }], { x: 0, y: 0, width: 200, height: 200 });
    expect(p.x >= 314 || p.y >= 314 || p.x <= -134 || p.y <= -134).toBe(true);
  });
  it('a free card half under the top strip moves onto the screen', () => {
    const box = { x: 0, y: -60, width: 100, height: 100 };
    const p = freeSpot(box, [], { x: 0, y: 0, width: 800, height: 800 });
    expect(p.y >= 0 && p.x >= 0).toBe(true);
  });
  it('a card bigger than the screen stays where it was put', () => {
    const box = { x: 0, y: 0, width: 1000, height: 1000 };
    expect(freeSpot(box, [], { x: 0, y: 0, width: 800, height: 800 })).toEqual(box);
  });
  it('a card wider than the screen (a phone) takes the first free spot, without scanning far', () => {
    const box = { x: 0, y: 0, width: 376, height: 180 };
    const many = Array.from({ length: 2000 }, (_, i) => ({ x: (i % 50) * 400, y: Math.floor(i / 50) * 400, width: 10, height: 10 }));
    many.push({ x: -10, y: -10, width: 50, height: 50 });
    const p = freeSpot(box, many, { x: 0, y: 0, width: 358, height: 600 });
    // The FIRST free spot: next to where it was put, never a far ring a full scan would reach.
    expect(Math.abs(p.x - box.x) + Math.abs(p.y - box.y)).toBeLessThanOrEqual(2 * 212);
    expect(many.every((o) => p.x >= o.x + o.width + 16 || o.x >= p.x + p.width + 16 || p.y >= o.y + o.height + 16 || o.y >= p.y + p.height + 16)).toBe(true);
  });
});
