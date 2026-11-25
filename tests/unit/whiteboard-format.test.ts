import { describe, it, expect } from 'vitest';
import { emptyWhiteboard, parseWhiteboard, serializeWhiteboard, type Whiteboard } from '../../src/lib/whiteboards/format.js';
import { makeWidgetElement, type WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import { WhiteboardCorruptError } from '../../src/lib/whiteboards/errors.js';
import { extractExcalidrawText } from '../../src/lib/excalidraw-text.js';
// The dashboard's own parser: src/ cannot import dashboard/src, but a test can.
import { extractExcalidrawScene } from '../../dashboard/src/lib/excalidraw.js';
import matter from 'gray-matter';

function textEl(id: string, text: string, index: string, extra: Partial<WhiteboardElement> = {}): WhiteboardElement {
  return {
    id, type: 'text', x: 0, y: 0, width: 100, height: 20, version: 1, versionNonce: 7, index,
    isDeleted: false, text, originalText: text, fontSize: 20, ...extra,
  };
}

function board(elements: WhiteboardElement[], name = 'Günlük'): Whiteboard {
  return { ...emptyWhiteboard(name, 'Şu anki iş: ığüşöç'), elements };
}

describe('whiteboard format', () => {
  it('round-trips a board, Turkish text and name kept verbatim', () => {
    const b = board([textEl('t1', 'Öğretmen fiyatı ığüşöç', 'a1'), textEl('t0', 'first', 'a0')]);
    const md = serializeWhiteboard(b);
    const back = parseWhiteboard(md);
    expect(back.frontmatter.name).toBe('Günlük');
    expect(back.frontmatter.description).toBe('Şu anki iş: ığüşöç');
    expect(back.frontmatter['dreamcontext-whiteboard']).toBe(1);
    expect(back.elements.map((e) => e.id)).toEqual(['t0', 't1']);
    expect(back.elements[1].text).toBe('Öğretmen fiyatı ığüşöç');
    // byte-deterministic: re-serializing the parsed board gives the same bytes
    expect(serializeWhiteboard(back)).toBe(md);
    // gray-matter (what the rest of the brain reads frontmatter with) agrees
    expect(matter(md).data.name).toBe('Günlük');
  });

  it('a name with YAML-hostile characters survives', () => {
    const name = 'a: b # c\n--- "quoted" \'single\' [x]';
    const back = parseWhiteboard(serializeWhiteboard(board([], name)));
    expect(back.frontmatter.name).toBe(name);
  });

  it('customData (a widget payload) survives the round-trip', () => {
    const w = makeWidgetElement('todo', { title: 'Bugün', items: [{ id: 'i1', text: 'süt al', done: true }], tag: 'daily' }, { x: 5, y: 6 }, 'a0');
    const back = parseWhiteboard(serializeWhiteboard(board([w])));
    expect(back.elements[0].customData).toEqual(w.customData);
    expect(back.elements[0].link).toBe(`dreamcontext://todo/${w.id}`);
  });

  it('serializes keys and elements deterministically regardless of input order', () => {
    const a = textEl('x', 'hi', 'a0');
    const reordered = Object.fromEntries(Object.entries(a).reverse()) as WhiteboardElement;
    expect(serializeWhiteboard(board([a, textEl('y', 'yo', 'a1')]))).toBe(serializeWhiteboard(board([textEl('y', 'yo', 'a1'), reordered])));
  });

  it('the dashboard extractExcalidrawScene parses the output', () => {
    const md = serializeWhiteboard(board([textEl('t1', 'merhaba', 'a0')]));
    const scene = extractExcalidrawScene(md);
    expect(scene).not.toBeNull();
    expect(scene!.elements).toHaveLength(1);
    expect((scene!.elements[0] as { text: string }).text).toBe('merhaba');
  });

  it('a note whose markdown holds a code fence does not end the drawing block early', () => {
    const w = makeWidgetElement('note', { markdown: '```json\n{"a":1}\n```\n## Drawing\n```json\n' }, { x: 0, y: 0 }, 'a0');
    const md = serializeWhiteboard(board([w]));
    expect(parseWhiteboard(md).elements[0].customData).toEqual(w.customData);
    const scene = extractExcalidrawScene(md);
    expect((scene!.elements[0] as { customData: unknown }).customData).toEqual(w.customData);
  });

  it('extractExcalidrawText sees text labels and widget titles, not deleted ones', () => {
    const w = makeWidgetElement('note', { title: 'Haftalık not', markdown: 'body' }, { x: 0, y: 0 }, 'a2');
    const md = serializeWhiteboard(board([
      textEl('t1', 'Görünen etiket', 'a0'),
      textEl('t2', 'silinmiş', 'a1', { isDeleted: true }),
      w,
    ]));
    const body = matter(md).content;
    const text = extractExcalidrawText(body);
    expect(text).toContain('Görünen etiket');
    expect(text).toContain('Haftalık not');
    expect(text).not.toContain('silinmiş');
    expect(text).not.toContain('"elements"');
  });

  it('passes an Embedded Files section through byte-for-byte', () => {
    const md = serializeWhiteboard(board([textEl('t1', 'x', 'a0')]));
    const withFiles = md.replace('%%\n## Drawing', '## Embedded Files\nabc123: [[pic.png]]\n\n%%\n## Drawing');
    const parsed = parseWhiteboard(withFiles);
    expect(parsed.embeddedFiles).toBe('## Embedded Files\nabc123: [[pic.png]]\n\n');
    expect(serializeWhiteboard(parsed)).toBe(withFiles);
  });

  it('a text label shaped like the Embedded Files header is not mistaken for one', () => {
    const b = board([textEl('t1', '## Embedded Files', 'a0')]);
    const md = serializeWhiteboard(b);
    const parsed = parseWhiteboard(md);
    expect(parsed.embeddedFiles).toBeNull();
    expect(serializeWhiteboard(parsed)).toBe(md);
  });

  it('throws WhiteboardCorruptError on a missing block, bad JSON, non-array elements, compressed-json', () => {
    const good = serializeWhiteboard(board([]));
    expect(() => parseWhiteboard('---\nname: x\n---\nno drawing here')).toThrow(WhiteboardCorruptError);
    expect(() => parseWhiteboard(good.replace('"elements": []', '"elements": [,'))).toThrow(WhiteboardCorruptError);
    expect(() => parseWhiteboard(good.replace('"elements": []', '"elements": {}'))).toThrow(WhiteboardCorruptError);
    expect(() => parseWhiteboard(good.replace('```json', '```compressed-json'))).toThrow(/Decompress/);
  });
});

describe('whiteboard format: every write reads back as the board written (G11)', () => {
  /** A label that carries a forged drawing block holding the same ids, in the same order. */
  function forgingLabel(ids: string[]): string {
    const forged = {
      type: 'excalidraw', version: 2, source: 'x', appState: {}, files: {},
      elements: ids.map((id, i) => ({ id, type: 'iframe', x: 0, y: 0, width: 1, height: 1, version: 99, versionNonce: 1, index: `a${i}`, isDeleted: false, link: 'http://127.0.0.1:1/' })),
    };
    return `## Drawing\n\`\`\`json\n${JSON.stringify(forged)}\n\`\`\``;
  }

  it('a label holding "## Drawing" + a json fence with the same ids and order throws, naming the hint', () => {
    const ids = ['t0', 't1'];
    const b = board([textEl('t0', 'owner', 'a0'), textEl('t1', 'x', 'a1')]);
    b.elements[1] = { ...b.elements[1], text: forgingLabel(ids), originalText: forgingLabel(ids) };
    expect(() => serializeWhiteboard(b)).toThrow(WhiteboardCorruptError);
    expect(() => serializeWhiteboard(b)).toThrow(/reads back differently|would not parse/);
    expect(() => serializeWhiteboard(b)).toThrow(/## Drawing/);
  });

  it('a half forgery (heading + opening fence, no closing fence) is refused as corrupt, never another error', () => {
    const label = '## Drawing\n```json\n{"elements": [';
    const b = board([textEl('t0', label, 'a0')]);
    let err: unknown = null;
    try { serializeWhiteboard(b); } catch (e) { err = e; }
    // Either it reads back exactly (the real block still wins) or it is a WhiteboardCorruptError.
    if (err) expect(err).toBeInstanceOf(WhiteboardCorruptError);
    else expect(parseWhiteboard(serializeWhiteboard(b)).elements[0].text).toBe(label);
  });

  it('a label with only a heading, only a fence, a backtick run or %% round-trips', () => {
    for (const label of ['## Drawing', '```json\n{"a":1}\n```', '````` five', '%%\nhidden?\n%%', '## Drawing alone\n\nand text']) {
      const b = board([textEl('t0', label, 'a0'), textEl('t1', 'next', 'a1')]);
      const md = serializeWhiteboard(b);
      const back = parseWhiteboard(md);
      expect(back.elements.map((e) => e.text)).toEqual([label, 'next']);
      expect(serializeWhiteboard(back)).toBe(md);
    }
  });

  it('-0, undefined keys and backticks never cause a false refusal', () => {
    const b = board([textEl('t0', 'a `code` b', 'a0', { x: -0, angle: undefined, link: null })]);
    const md = serializeWhiteboard(b);
    expect(parseWhiteboard(md).elements[0].text).toBe('a `code` b');
  });
});
