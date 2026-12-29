/**
 * A drawing in a Threads post or reply is drawn (owner 2026-12-26: a member answered him with a
 * `dream-html` block and he saw nothing). The page's half; the words are in
 * tests/unit/threads-post-blocks.test.ts and the real browser in scripts/verify/threads-drawing.mjs.
 * Invented content only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { threadsParts } from '../../dashboard/src/components/threads/threadsBody.js';
import { foldCut, FOLD_DRAWING_PX } from '../../dashboard/src/components/threads/LongMessage.js';
import { grownTop, THREAD_CLEARANCE } from '../../dashboard/src/components/threads/useThreadFollow.js';
import { captureRowAnchor } from '../../dashboard/src/hooks/useChatScroller.js';
import { plainBody } from '../../dashboard/src/components/threads/phoneThreadsModel.js';
import { SANDBOX_CSP } from '../../dashboard/src/lib/sandboxHtml.js';
import { DRAWING_LINE } from '../../src/lib/threads/post-blocks.js';
import { buildStandaloneHtml } from '../../dashboard/src/components/sleepy/chat/htmlExport.js';
import { buildChatSrcdoc } from '../../dashboard/src/components/sleepy/chat/chatHtmlKit.js';
import { MAX_HTML_BYTES, MAX_HTMLS_PER_MESSAGE } from '../../dashboard/src/components/sleepy/chat/chatActions.js';

const src = (f: string) => readFileSync(join(import.meta.dirname, '..', '..', 'dashboard', 'src', f), 'utf8');
const draw = (inner: string) => `\`\`\`dream-html\n${inner}\n\`\`\``;
const CARD = '<div class="dc-card"><b>Roses</b><p>Water at noon</p></div>';

describe('what a post becomes on the page', () => {
  it('a drawing is drawn between the words around it, in written order', () => {
    const parts = threadsParts(`Two beds.\n\n${draw(CARD)}\n\nShall I start?`);
    expect(parts.map((p) => p.kind)).toEqual(['md', 'drawing', 'md']);
    expect(parts[1]).toMatchObject({ kind: 'drawing', html: CARD });
    expect(parts[0]).toMatchObject({ text: 'Two beds.' });
    expect(parts[2]).toMatchObject({ text: 'Shall I start?' });
  });

  it('a post that is only a drawing is not empty', () => {
    expect(threadsParts(draw(CARD)).map((p) => p.kind)).toEqual(['drawing']);
  });

  it('an unfinished, an empty and a too large drawing are told in words, never raw', () => {
    for (const md of [`Look:\n\n\`\`\`dream-html\n${CARD}`, `Look:\n\n${draw(' ')}`, `Look:\n\n${draw(CARD + `<i>${'x'.repeat(MAX_HTML_BYTES)}</i>`)}`]) {
      const parts = threadsParts(md);
      expect(parts.map((p) => p.kind)).toEqual(['md']);
      const text = (parts[0] as { text: string }).text;
      expect(text).toMatch(/Drawing|A drawing is in this post/i);
      expect(text).not.toMatch(/<div|dream-html/);
    }
  });

  it('past the chat\'s own limit the rest are words', () => {
    const parts = threadsParts(Array.from({ length: MAX_HTMLS_PER_MESSAGE + 2 }, (_, i) => draw(`<p>Bed ${i}</p>`)).join('\n\n'));
    expect(parts.filter((p) => p.kind === 'drawing')).toHaveLength(MAX_HTMLS_PER_MESSAGE);
    expect((parts.at(-1) as { text: string }).text).toContain(`Bed ${MAX_HTMLS_PER_MESSAGE + 1}`);
  });

  it('a drawing\'s own words are data too: no tag gets through the fallback', () => {
    const [p] = threadsParts('```dream-html\n<p>&lt;img src=x onerror=alert(1)&gt; [go](javascript:alert(1))</p>');
    expect((p as { text: string }).text).not.toMatch(/(?<!\\)<img|(?<!\\)\[go\]/);
  });

  it('a link defined after a drawing still works before it', () => {
    const [first] = threadsParts(`See [the plan][p].\n\n${draw(CARD)}\n\n[p]: https://example.com/plan`);
    expect((first as { text: string }).text).toContain('[p]: https://example.com/plan');
  });

  it('a list\'s one-line preview says the drawing in words', () => {
    expect(plainBody({ body: draw(CARD) })).toMatch(/Roses.*Water at noon/);
  });
});

describe('a post\'s drawing has no say in the app', () => {
  const view = src('components/sleepy/chat/HtmlView.tsx');
  it('Threads draws with the chat\'s component, locked', () => {
    expect(src('components/threads/ThreadDrawing.tsx')).toMatch(/<HtmlView html=\{html\} locked /);
  });
  it('in the page it is a picture: no cursor, press or scroll of his is ever in it', () => {
    expect(view).toMatch(/inert=\{locked && mode === 'card'\}/);
  });
  it('no script of its own runs, only the host\'s; no refresh and no link takes the frame away', () => {
    const html = '<meta http-equiv="refresh" content="0;url=https://x.test"><p onclick="a()">Hi</p><script>evil()</script>';
    const page = buildChatSrcdoc({ html, tokens: {}, hostScriptsOnly: true });
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(page)?.[1];
    expect(nonce).toBeTruthy();
    expect(/content="([^"]*)"/.exec(page)?.[1]).not.toMatch(/script-src[^;]*unsafe-inline/);
    const [head, body] = page.split('</head><body>');
    expect(head).toContain(`<script nonce="${nonce}">`);
    expect(body).toContain('<script>evil()</script>');
    expect(body).not.toContain(nonce as string);
    expect(body).not.toMatch(/<meta/i);
    const held = buildChatSrcdoc({ html: '<BASE href="https://x.test"><div><template shadowRootMode="closed">a</template></div>', tokens: {}, hostScriptsOnly: true }).split('</head><body>')[1];
    expect(held).not.toMatch(/<base|[^-]shadowrootmode/i);
    // A chart saved by a drawing program: its notes are no refresh, and stay as written.
    const chart = '<svg><metadata>made by</metadata><g><rect width="80" height="90"/></g></svg>';
    expect(buildChatSrcdoc({ html: chart, tokens: {}, hostScriptsOnly: true })).toContain(chart);
    expect(buildChatSrcdoc({ html, tokens: {}, hostScriptsOnly: true })).not.toContain(nonce as string);
    // The chat is as it was.
    const chat = buildChatSrcdoc({ html, tokens: {} });
    expect(chat).toContain(SANDBOX_CSP);
    expect(chat).toContain(html);
    expect(view.match(/hostScriptsOnly: locked,/g)).toHaveLength(2); // the frame, and its file
    expect(view).toMatch(/<ExportActions\s+frameRef=\{fullFrame\}\s+locked=\{locked\}/);
  });
  it('nor in the file he downloads', () => {
    const html = '<meta http-equiv="refresh" content="0;url=https://x.test"><p>Hi</p><script>evil()</script>';
    const made = { html, tokens: {}, meta: { title: 'Beds' } };
    const file = buildStandaloneHtml({ ...made, hostScriptsOnly: true });
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(file)?.[1];
    expect(nonce).toBeTruthy();
    expect(file.match(/<script>/g)).toHaveLength(1); // the drawing's own, which has no mark
    expect(file).not.toMatch(/http-equiv="refresh"[^>]*>(?<!<x-meta[^>]*>)/);
    expect(buildStandaloneHtml(made)).toContain(SANDBOX_CSP);
  });
  it('a press on a row that shows only the line is a press on the message', () => {
    expect(src('components/threads/ThreadDrawing.tsx')).toMatch(/if \(!near\) return; e\.stopPropagation\(\)/);
  });
  it('a drawing made by its script alone is a line, never an empty card', () => {
    expect(threadsParts(draw('<canvas id="c"></canvas><script>paint()</script>'))).toEqual([{ kind: 'md', text: DRAWING_LINE }]);
    expect(threadsParts(draw('<div><template shadowrootmode="open"><p>Hidden</p></template></div>'))[0].kind).toBe('md');
    expect(threadsParts(draw('<p>Roses</p><script>paint()</script>'))[0].kind).toBe('drawing');
  });
  it('locked: presses, chords and selections are not replayed; only Esc closes its own large view', () => {
    const gate = view.indexOf('if (locked) {\n        if (readChordMessage');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(view.indexOf('const press = readPressMessage(event.data);'));
    expect(view).toMatch(/useFrameSelection\(frameRef, onCommented, locked\)/);
    expect(view).toMatch(/mode="full"[\s\S]{0,200}locked=\{locked\}/);
  });
  it('the sandbox is the chat\'s own', () => {
    expect(view.match(/sandbox=\{[^}]*\}/g)?.every((s) => s === 'sandbox={CHAT_HTML_SANDBOX}')).toBe(true);
    expect(src('components/threads/ThreadDrawing.tsx')).not.toMatch(/<iframe|sandbox=|dangerouslySetInnerHTML/);
  });
});

describe('his place while drawings take their height', () => {
  it('the fold shows a drawing\'s top, not all of it', () => {
    const top = 60;
    expect(foldCut(2000, 24, [{ top, bottom: top + FOLD_DRAWING_PX }])).toBe(top + FOLD_DRAWING_PX);
  });

  it('a view at the end follows it, but not past the start of an answer that just came', () => {
    expect(grownTop(500, 900, null)).toBe(900);
    expect(grownTop(500, 900, 700)).toBe(700 - THREAD_CLEARANCE);
    expect(grownTop(500, 900, 2000)).toBe(900);
    expect(grownTop(500, 900, 100)).toBe(500);
  });

  it('inside a message with a drawing the anchor is the part he reads', () => {
    const el = (top: number, bottom: number, extra: object = {}) => ({ getBoundingClientRect: () => ({ top, bottom }), ...extra });
    const parts = [el(-900, -500), el(-500, -20), el(-20, 200)];
    const row = el(-900, 200, { dataset: { itemId: 'a' }, querySelectorAll: () => parts });
    const box = el(0, 800);
    expect(captureRowAnchor(box as never, [row] as never)).toEqual({ row: parts[2], offset: -20 });
  });
});
