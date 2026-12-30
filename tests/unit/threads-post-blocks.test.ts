/**
 * A chat block in a Threads post is drawn or told in words, never an empty place, raw HTML or raw
 * JSON (owner 2026-12-26: a member answered with a drawing and he saw nothing). This file holds the
 * words; tests/dashboard/threads-drawing.test.ts holds the page. Invented content only.
 */
import { describe, expect, it } from 'vitest';
import { VIEW_TYPES } from '../../src/lib/chat-view-spec.js';
import { plainPostText } from '../../src/lib/automations/threads.js';
import { plainSnippet } from '../../src/lib/threads/widget-rows.js';
import { titleOfUntitled } from '../../src/lib/threads/feed.js';
import { blockWords, BROKEN_CARD_LINE, DRAWING_LINE, drawingLines, plainWithBlocks, postInWords, postPieces, type PostBlock } from '../../src/lib/threads/post-blocks.js';

const DRAWING = '```dream-html\n<style>.a{color:red}</style><div class="a"><div><b>Garden</b> list</div><div>Water the <i>roses</i>.</div><script>var hidden = 1;</script></div>\n```';
const view = (o: unknown): PostBlock => ({ kind: 'block', name: 'view', title: '', code: JSON.stringify(o), closed: true });
const RAW = /[{}<>]|"type"|dream-/;

/** One of each type an agent may write, with what a reader must find in its words. */
const CARDS: Record<string, { card: Record<string, unknown>; says: string[] }> = {
  insight: { card: { id: 'weekly-visits' }, says: ['weekly-visits'] },
  checklist: { card: { id: 'c', title: 'Open the gate', intro: 'Two steps', items: [{ id: '1', text: 'Find the key', hint: 'under the pot' }] }, says: ['Open the gate', 'Two steps', 'Find the key', 'under the pot'] },
  secret: { card: { id: 's', title: 'Garden key', fields: [{ key: 'GARDEN_KEY', value: 'hunter2', hint: 'hunter3' }], value: 'hunter4', intro: 'hunter5' }, says: ['Garden key', 'GARDEN_KEY'] },
  run: { card: { id: 'r', command: 'garden open --__now__', why: 'It asks for your code', cwd: 'tools/gate' }, says: ['garden open --__now__', 'It asks for your code', 'tools/gate'] },
  mcp: { card: { id: 'm', servers: ['weather', 'maps'], why: 'For the forecast' }, says: ['weather', 'maps', 'For the forecast'] },
  pin: { card: { id: 'p', facts: [{ label: ':5173', url: 'http://localhost:5173' }], lede: 'The gate runs', detail: 'Since noon' }, says: [':5173', 'The gate runs', 'Since noon'] },
  'agent-thread': { card: { slug: 'gardener' }, says: ['gardener'] },
  automation: { card: { slug: 'water-daily' }, says: ['water-daily', 'waits for your approval'] },
  learned: { card: { id: 'k7m2' }, says: ['k7m2'] },
  'app-request': { card: { id: 'req-1' }, says: ['req-1', 'waits for your answer'] },
};
const SILENT = ['title', 'checkout', 'voice'];

describe('every card type is told in words', () => {
  it('knows every type the chat has', () => {
    expect([...Object.keys(CARDS), ...SILENT].sort()).toEqual([...VIEW_TYPES].sort());
  });

  it.each(Object.entries(CARDS))('%s', (type, { card, says }) => {
    for (const form of ['md', 'bare'] as const) {
      const words = blockWords(view({ type, ...card }), form);
      for (const s of says) expect(words.replace(/\\/g, '')).toContain(s);
      expect(words).not.toMatch(RAW);
    }
  });

  it.each(SILENT)('%s only steers a chat and says nothing', (type) => {
    expect(blockWords(view({ type, text: 'x', path: '/x', on: true }), 'md')).toBe('');
  });

  it('a secret is its title and key names, nothing else it carries', () => {
    expect(blockWords(view({ type: 'secret', ...CARDS.secret.card }), 'md')).not.toMatch(/hunter/);
    expect(blockWords(view({ type: 'secret', title: 'K', fields: [{ key: 'sk-live 123' }] }), 'bare')).not.toContain('123');
  });

  it('a card nobody can read, an empty one and an unknown one each say so', () => {
    expect(blockWords({ ...view(null), code: '{nope' }, 'md')).toBe(BROKEN_CARD_LINE);
    for (const c of [null, [], 'x', {}, { type: 'run' }, { type: 'insight' }, { type: 'checklist' }]) expect(blockWords(view(c), 'md')).toBe(BROKEN_CARD_LINE);
    expect(blockWords(view({ type: 'hologram' }), 'md')).toContain('hologram');
  });

  it('buttons are their labels and targets; only an https address is a link', () => {
    const b = (code: unknown): PostBlock => ({ kind: 'block', name: 'actions', title: '', code: JSON.stringify(code), closed: true });
    const out = blockWords(b([
      { label: 'Open [it]', action: 'task', id: 'water-roses' }, { label: 'Site', action: 'url', url: 'https://example.com/a(b)' },
      { label: 'Bad', action: 'url', url: 'javascript:alert(1)' }, { label: 'Say yes', action: 'ask', text: 'Yes, water them' }, { label: 'See', action: 'file', path: 'docs/a.md' },
    ]), 'md');
    expect(out).toBe('- Open \\[it\\]: task `water-roses`\n- [Site](https://example.com/a%28b%29) (example.com)\n- Bad\n- Say yes: “Yes, water them”\n- See: `docs/a.md`');
    expect(blockWords(b([]), 'md')).toBe(BROKEN_CARD_LINE);
  });
});

describe('a drawing in words', () => {
  it('its text in reading order, with no script, style or tag', () => {
    expect(drawingLines(DRAWING.split('\n')[1])).toEqual(['Garden list', 'Water the roses.']);
  });

  it('entities, alt words, a broken tag, an unclosed script, an entity out of range', () => {
    expect(drawingLines('<p>a &lt; b &#8212; c</p><img alt="A map"><p>d</p>')).toEqual(['a < b — c', 'A map', 'd']);
    expect(drawingLines('<p>kept</p><script>var lost = 1;')).toEqual(['kept']);
    expect(drawingLines('<p>kept</p><div title="x')).toEqual(['kept']);
    expect(drawingLines('<p>x&#99999999;y</p>')).toEqual(['x y']);
  });

  it('one with no words has its own line', () => {
    const b: PostBlock = { kind: 'block', name: 'html', title: '', code: '<svg><path d="M0 0"/></svg>', closed: true };
    expect(blockWords(b, 'md')).toBe(DRAWING_LINE);
    expect(blockWords(b, 'bare')).toBe(DRAWING_LINE);
  });

  it('reads a hostile one in linear time', () => {
    const t = Date.now();
    for (const bad of ['<!--', '<script>', '<script ', '<a "', '<', '&#']) drawingLines(bad.repeat(60_000));
    postPieces(`${'> '.repeat(20_000)}x \`\`\`\n${'- '.repeat(20_000)}\`\`\`dream-html\n<p>`);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe('where a block starts and ends', () => {
  it('text, block and text in written order', () => {
    expect(postPieces(`Before\n\n${DRAWING}\nAfter`).map((p) => (p.kind === 'text' ? p.text.trim() : p.name))).toEqual(['Before', 'html', 'After']);
  });

  it('a post that explains a block keeps it as code', () => {
    const md = '````md\n```dream-html\n<p>x</p>\n```\n````';
    expect(postPieces(md)).toEqual([{ kind: 'text', text: md }]);
  });

  it('inside a list item or a quote it is a block too', () => {
    expect(postPieces('- one\n  ```dream-html\n  <p>x</p>\n  ```\n  more\n- two').map((p) => (p.kind === 'text' ? p.text : p.code.trim()))).toEqual(['- one', '<p>x</p>', 'more\n- two']);
    expect(postPieces('> ```dream-html\n> <p>x</p>\n> ```').map((p) => (p.kind === 'block' ? p.code : 'text'))).toEqual(['<p>x</p>']);
  });

  it('with no closing fence it runs to the end and says it is unfinished', () => {
    expect(postPieces('a\n```dream-html\n<p>x</p>')).toMatchObject([{ kind: 'text' }, { kind: 'block', closed: false }]);
  });
});

describe('the places that have words only', () => {
  it('a banner of a reply that is only a drawing is its words, never empty', () => {
    expect(plainPostText(DRAWING)).toBe('Drawing: Garden list Water the roses.');
    expect(plainPostText('```dream-html\n<svg></svg>\n```')).toBe(DRAWING_LINE);
    expect(plainPostText('```dream-html\n<p>cut sho')).toBe('Drawing: cut sho');
  });

  it('a command keeps its marks beside stripped markdown', () => {
    expect(plainPostText('**Run** this:\n```dream-view\n{"type":"run","command":"a __b__ **c**"}\n```')).toBe('Run this: a __b__ **c**');
  });

  it('buttons are left out beside words, and told when they are all there is', () => {
    const row = '```dream-actions\n[{"label":"Open it","action":"task","id":"x"}]\n```';
    expect(plainPostText(`Done.\n${row}`)).toBe('Done.');
    expect(plainPostText(row)).toBe('Open it: task x');
  });

  it('the widget line and an untitled post\'s title', () => {
    expect(plainSnippet(DRAWING)).toBe('Drawing: Garden list Water the roses.');
    expect(titleOfUntitled(DRAWING).title).toBe('Drawing: Garden list Water the roses.');
  });

  it('the clipboard has words, and a post with no block is untouched', () => {
    expect(postInWords(`Look:\n\n${DRAWING}`)).toBe('Look:\n\nDrawing, in words:\n\nGarden list\nWater the roses.');
    expect(postInWords('a  \n\n\n**b**')).toBe('a  \n\n\n**b**');
  });
});

describe('review r1', () => {
  it('a Turkish capital before a style shifts nothing', () => {
    expect(drawingLines(`<p>${'İ'.repeat(60)}</p><style>.a{color:red}</style><p>Gül</p>`)).toEqual(['İ'.repeat(60), 'Gül']);
  });
  it('an untitled post that opens on a listed or quoted drawing keeps it whole', () => {
    for (const mark of ['- ', '> ', '1. ']) {
      const text = `${mark}\`\`\`dream-html\n${mark === '> ' ? '> ' : '  '}<p>Roses</p>\n${mark === '> ' ? '> ' : '  '}\`\`\``;
      expect(titleOfUntitled(text)).toMatchObject({ body: text, titleInBody: true });
    }
  });
});

describe('a long post made to be slow', () => {
  // Each was seconds to a minute before; the bound is loose, for a busy machine.
  it('a scan costs its length, whatever the marks', () => {
    const n = 120_000;
    for (const post of [
      `${'>'.repeat(n)}\`\`\`dream-html\n${'\n'.repeat(n)}`,
      `${'> '.repeat(n / 2)}\`\`\`dream-html\n${'>\n'.repeat(n / 2)}`,
    ]) {
      const from = performance.now();
      postInWords(post);
      expect(performance.now() - from).toBeLessThan(1500);
    }
  });
  it('a very long code block is read, not thrown on: one post never breaks the feed', () => {
    for (const close of ['\n```\n', '']) {
      const post = `\`\`\`text\n${'\n'.repeat(400_000)}${close}dream-html`;
      expect(postPieces(post)).toEqual([{ kind: 'text', text: post }]);
      expect(plainWithBlocks(post, () => 'words')).toBe('words');
    }
  });
  it('and a quoted block still loses exactly its own marks', () => {
    const [b] = postPieces('> > ```dream-html\n> > <p>a</p>\n>\t> > b\n>c\n> > ```');
    expect(b).toMatchObject({ code: '<p>a</p>\n> b\nc', closed: true });
  });
});
