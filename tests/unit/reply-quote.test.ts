/**
 * What a reply's quote reads of the message it answers (owner 2026-12-13): his words and the first
 * thing he attached, never a `[Picture N: …]` / `[Video N: …]` / `[Voice N: …]` line, a path, a ref
 * or a `<voice-take>` block. The same parsers as his bubble, so a message reads alike in both.
 */
import { describe, it, expect, beforeAll } from 'vitest';

(globalThis as { self?: unknown }).self ??= globalThis;
let replyQuote: (raw: string) => { words: string; media: { kind: string; path?: string } | null; count: number };

beforeAll(async () => {
  (globalThis as Record<string, unknown>).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as Record<string, unknown>).window ??= globalThis;
  ({ replyQuote } = await import('../../dashboard/src/components/sleepy/chat/replyQuote.js'));
}, 60_000);

const PIC = '/Users/x/projects/orbit/_dream_context/tmp/agent-drops/phone-1797114136808-34a5da75.png';

describe('replyQuote', () => {
  it('a picture line then his words: the picture, his words, no path', () => {
    const q = replyQuote(`[Picture 1: ${PIC}]\nBu ekranda başlık neye cevap verdiğini söylemiyor`);
    expect(q).toEqual({ words: 'Bu ekranda başlık neye cevap verdiğini söylemiyor', media: { kind: 'picture', path: PIC }, count: 1 });
  });

  it('a quoted path with a space is unquoted', () => {
    const q = replyQuote("[Picture 1: '/tmp/Clean Shot 1.png']\nhi");
    expect(q.media).toEqual({ kind: 'picture', path: '/tmp/Clean Shot 1.png' });
    expect(q.words).toBe('hi');
  });

  it('two pictures with words about each: the first picture, all his words', () => {
    const q = replyQuote(`intro\n\n[Picture 1: /a/one.png]\nfirst\n[Picture 2: /a/two.jpg]\nsecond`);
    expect(q.media).toEqual({ kind: 'picture', path: '/a/one.png' });
    expect(q.count).toBe(2);
    expect(q.words).toBe('intro first second');
  });

  it('a video line alone: the video, no words', () => {
    const q = replyQuote('[Video 1: /tmp/rec.mov]');
    expect(q).toEqual({ words: '', media: { kind: 'video', path: '/tmp/rec.mov' }, count: 1 });
  });

  it('a voice line with its spoken words and the dictation block: a voice note, the words only', () => {
    const q = replyQuote('[Voice 1: vt_8c41e0d2a97f4b1e9d6c3a5f0b2e7d18]\nBaşlık iki satıra taşıyor\n<voice-take ref="vt_8c41e0d2a97f4b1e9d6c3a5f0b2e7d18" lang="tr" quality="ok"/>');
    expect(q).toEqual({ words: 'Başlık iki satıra taşıyor', media: { kind: 'voice' }, count: 1 });
  });

  it('files folded at the end of his words (the composer\'s files)', () => {
    const q = replyQuote('look at this /tmp/a.png');
    expect(q.media).toEqual({ kind: 'picture', path: '/tmp/a.png' });
    expect(q.words).toBe('look at this');
  });

  it('a non-image file on a picture chip is a file', () => {
    expect(replyQuote('[Picture 1: /tmp/brief.pdf]\nread it').media).toEqual({ kind: 'file', path: '/tmp/brief.pdf' });
  });

  it('a card mention reads as its title; plain words stay as they are', () => {
    expect(replyQuote('fix @card:abc123 “Pricing card” please').words).toBe('fix Pricing card please');
    expect(replyQuote('Ajanda kartındaki sayıyı da   kaldıralım\nkalabalık')).toEqual({ words: 'Ajanda kartındaki sayıyı da kaldıralım kalabalık', media: null, count: 0 });
  });

  it('never a bracket, path or ref in the words', () => {
    for (const raw of [`[Picture 1: ${PIC}]`, '[Video 2: /tmp/x.mp4]\nok', '[Voice 1: vt_8c41e0d2a97f4b1e9d6c3a5f0b2e7d18]']) {
      const { words } = replyQuote(raw);
      expect(words).not.toMatch(/\[|\/Users|\/tmp|vt_/);
    }
  });
});
