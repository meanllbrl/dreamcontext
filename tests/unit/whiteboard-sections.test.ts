import { describe, it, expect } from 'vitest';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import {
  boardSections,
  outlineLines,
  resolveSection,
  sectionOf,
  sectionText,
  OUTLINE_MAX,
  CLUSTER_GAP,
} from '../../src/lib/whiteboards/sections.js';

const el = (o: Partial<WhiteboardElement> & { id: string; type: string }): WhiteboardElement =>
  ({ version: 1, isDeleted: false, x: 0, y: 0, width: 10, height: 10, ...o }) as WhiteboardElement;
const tagged = (tag: string, o: Partial<WhiteboardElement> & { id: string; type: string }) => el({ ...o, customData: { dcTag: tag } });
const text = (id: string, t: string, x: number, y: number, extra: Partial<WhiteboardElement> = {}) =>
  el({ id, type: 'text', x, y, width: 100, height: 20, text: t, originalText: t, fontSize: 16, ...extra });

describe('boardSections', () => {
  it('puts every live element in exactly one section; counts sum to the live count', () => {
    const els = [
      tagged('a', { id: 'a1', type: 'rectangle', x: 0, y: 0 }),
      tagged('a', { id: 'a2', type: 'rectangle', x: 5000, y: 0 }),
      tagged('b', { id: 'b1', type: 'rectangle', x: 0, y: 500 }),
      text('u1', 'Loose note', 3000, 3000),
      el({ id: 'u2', type: 'rectangle', x: 3050, y: 3030 }),
      el({ id: 'far', type: 'ellipse', x: 9000, y: 9000 }),
      el({ id: 'dead', type: 'rectangle', isDeleted: true }),
    ];
    const secs = boardSections(els);
    const ids = secs.flatMap((s) => s.ids);
    expect(ids.sort()).toEqual(['a1', 'a2', 'b1', 'far', 'u1', 'u2']);
    expect(new Set(ids).size).toBe(ids.length);
    expect(secs.reduce((n, s) => n + s.count, 0)).toBe(6);
    expect(secs.map((s) => s.id)).toEqual(['tag:a', 'tag:b', 'auto:u1', 'auto:far']);
    expect(secs.find((s) => s.id === 'auto:u1')!.title).toBe('Loose note');
  });

  it('bound text follows its tagged container; an arrow joins what it binds; a frame and what it holds are one', () => {
    const els = [
      tagged('box', { id: 'r', type: 'rectangle', x: 0, y: 0, width: 200, height: 80 }),
      text('t', 'inside', 10, 10, { containerId: 'r' }),
      el({ id: 'n1', type: 'rectangle', x: 1000, y: 0 }),
      el({ id: 'n2', type: 'rectangle', x: 4000, y: 0 }),
      el({ id: 'arr', type: 'arrow', x: 1010, y: 5, width: 2990, height: 0, points: [[0, 0], [2990, 0]], startBinding: { elementId: 'n1' }, endBinding: { elementId: 'n2' } }),
      el({ id: 'f', type: 'frame', x: 8000, y: 0, width: 100, height: 100 }),
      el({ id: 'kid', type: 'rectangle', x: 20000, y: 0, frameId: 'f' }),
    ];
    const secs = boardSections(els);
    expect(sectionOf(secs, 't')!.id).toBe('tag:box');
    expect(sectionOf(secs, 'n1')).toBe(sectionOf(secs, 'n2'));
    expect(sectionOf(secs, 'arr')).toBe(sectionOf(secs, 'n1'));
    expect(sectionOf(secs, 'kid')).toBe(sectionOf(secs, 'f'));
  });

  it(`untagged boxes within ${CLUSTER_GAP}px join, farther ones do not`, () => {
    const near = [el({ id: 'p', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }), el({ id: 'q', type: 'rectangle', x: 100 + CLUSTER_GAP - 1, y: 0 })];
    expect(boardSections(near)).toHaveLength(1);
    const far = [el({ id: 'p', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }), el({ id: 'q', type: 'rectangle', x: 100 + CLUSTER_GAP + 1, y: 0 })];
    expect(boardSections(far)).toHaveLength(2);
  });

  it('the auto anchor is the top-most then left-most text, else the smallest id', () => {
    const secs = boardSections([text('low', 'b', 0, 50), text('top', 'a', 40, 0), el({ id: 'x', type: 'rectangle', x: 0, y: 0 })]);
    expect(secs[0].id).toBe('auto:top');
    expect(boardSections([el({ id: 'zz', type: 'rectangle' }), el({ id: 'aa', type: 'rectangle', x: 5 })])[0].id).toBe('auto:aa');
  });
});

describe('resolveSection', () => {
  const els = [
    tagged('plan', { id: 'p1', type: 'rectangle', x: 0, y: 0 }),
    text('t1', 'Old notes', 5000, 5000),
    el({ id: 't2', type: 'rectangle', x: 5050, y: 5000 }),
  ];
  const secs = boardSections(els);
  it('takes tag:x, #x, bare x, auto:<anchor>, auto:<any member> and a unique title', () => {
    expect(resolveSection(secs, 'tag:plan').id).toBe('tag:plan');
    expect(resolveSection(secs, '#plan').id).toBe('tag:plan');
    expect(resolveSection(secs, 'plan').id).toBe('tag:plan');
    expect(resolveSection(secs, 'auto:t1').id).toBe('auto:t1');
    expect(resolveSection(secs, 'auto:t2').id).toBe('auto:t1');
    expect(resolveSection(secs, 'Old notes').id).toBe('auto:t1');
  });
  it('refuses anything else listing the ids, and an auto: id that moved into a tag names the nearest section', () => {
    expect(() => resolveSection(secs, 'nope')).toThrow(/sections: tag:plan, auto:t1/);
    const moved = [...els.slice(0, 1), tagged('plan', { id: 't1', type: 'text', x: 10, y: 10 })];
    expect(() => resolveSection(boardSections(moved), 'auto:t1', moved)).toThrow(/no longer resolves.*nearest section is tag:plan/);
  });
});

describe('outline', () => {
  it(`a 988-element board in 12 tags gives an outline under ${OUTLINE_MAX} bytes`, () => {
    const els: WhiteboardElement[] = [];
    for (let t = 0; t < 12; t++) {
      for (let i = 0; i < 82; i++) els.push(tagged(`r${t}-bolum`, { id: `e${t}-${i}`, type: i % 3 ? 'text' : 'image', fileId: 'f'.repeat(40), text: `Satır ${i}`, x: t * 2000 + i, y: i * 10 }));
    }
    while (els.length < 988) els.push(tagged('r0-bolum', { id: `x${els.length}`, type: 'rectangle' }));
    const secs = boardSections(els);
    const { lines } = outlineLines(secs);
    expect(secs.reduce((n, s) => n + s.count, 0)).toBe(988);
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThanOrEqual(OUTLINE_MAX);
    expect(lines[0]).toMatch(/^ {2}tag:r0-bolum "Satır \d+" \d+ elements \(\d+ pictures\) @/);
  });

  it('folds the smallest sections into one line once the lines would pass the cap', () => {
    const els: WhiteboardElement[] = [];
    for (let i = 0; i < 400; i++) els.push(text(`t${i}`, `Kart numarası ${i} ve uzun bir başlık`, i * 1000, 0));
    els.push(...Array.from({ length: 5 }, (_, k) => tagged('big', { id: `b${k}`, type: 'rectangle', x: 0, y: 5000 })));
    const { lines, folded, listed } = outlineLines(boardSections(els));
    expect(Buffer.byteLength(lines.join('\n'))).toBeLessThanOrEqual(OUTLINE_MAX);
    expect(listed.some((s) => s.id === 'tag:big')).toBe(true);
    expect(folded.length).toBeGreaterThan(0);
    expect(lines.at(-1)).toMatch(/^ {2}\d+ more sections, \d+ elements \(ids: auto:t/);
  });
});

describe('sectionText', () => {
  it('lists text, pictures with file and mockup, labels a container with its bound text, and folds bare shapes', () => {
    const els = [
      tagged('s', { id: 'title', type: 'text', text: 'Başlık\nikinci satır', originalText: 'Başlık\nikinci satır', fontSize: 28 }),
      tagged('s', { id: 'btn', type: 'rectangle', x: 0, y: 40 }),
      el({ id: 'lbl', type: 'text', text: 'Kaydet', originalText: 'Kaydet', containerId: 'btn' }),
      tagged('s', { id: 'pic', type: 'image', fileId: 'abc', x: 0, y: 100, width: 390.4, height: 800.6 }),
      { ...tagged('s', { id: 'shot', type: 'image', fileId: 'def', x: 400, y: 100 }), customData: { dcTag: 's', dcMockup: { src: 'whiteboards/b/mockups/s/home.html', width: 390 } } } as WhiteboardElement,
      tagged('s', { id: 'deco1', type: 'rectangle', x: 0, y: 1000 }),
      tagged('s', { id: 'deco2', type: 'line', x: 0, y: 1020 }),
    ];
    const [sec] = boardSections(els);
    const lines = sectionText('b', sec, els, (id) => `whiteboards/b/files/${id}.png`);
    expect(lines[0]).toMatch(/^tag:s "Başlık ikinci satır" 7 elements \(2 pictures\)/);
    expect(lines).toContain('  title "Başlık ikinci satır" @0,0,10,10');
    expect(lines).toContain('  btn rect "Kaydet" (text lbl) @0,40,10,10');
    expect(lines).toContain('  pic pic whiteboards/b/files/abc.png @0,100,390,801');
    expect(lines).toContain('  shot pic whiteboards/b/files/def.png mockup:whiteboards/b/mockups/s/home.html @400,100,10,10');
    expect(lines).toContain('  1 rect without text: deco1');
    expect(lines).toContain('  1 line without text: deco2');
    expect(lines.some((l) => l.startsWith('  lbl '))).toBe(false);
  });

  it('counts a long run of unlabelled shapes instead of listing every id', () => {
    const els = Array.from({ length: 8 }, (_, i) => tagged('s', { id: `r${i}`, type: 'rectangle', x: i * 20, y: 0 }));
    const [sec] = boardSections(els);
    const lines = sectionText('b', sec, els, () => null);
    expect(lines).toContain(`  8 rects without text (ids: show b --section ${sec.id} --json)`);
    expect(lines.join('\n')).not.toContain('r7');
  });
});
