import { describe, expect, it } from 'vitest';
import { messageLine, messagePreview } from '../../src/lib/message-preview.js';

const PIC = '/Users/me/projects/dreamcontext-brain/_dream_context/tmp/agent-drops/phone-1796476651104-6c904ca9.png';

describe('messageLine', () => {
  it('a picture-only message reads as a photo, never its marker or path (owner 2026-12-14)', () => {
    expect(messageLine(`[Picture 1: ${PIC}]`)).toBe('📷 Photo');
  });

  it('a picture with his words reads as the words behind the photo icon', () => {
    expect(messageLine(`[Picture 1: ${PIC}]\nbu ekranı düzelt`)).toBe('📷 bu ekranı düzelt');
  });

  it('counts several pictures', () => {
    expect(messageLine(`[Picture 1: ${PIC}]\n[Picture 2: ${PIC}]`)).toBe('📷 2 photos');
  });

  it('a quoted path with spaces is one picture', () => {
    expect(messageLine("[Picture 1: '/Users/me/My Shots/a b.png']")).toBe('📷 Photo');
  });

  it('a voice note is its spoken words, or a voice message', () => {
    expect(messageLine('<voice-take ref=abc>\n[Voice 1: abc]\nmerhaba dünya')).toBe('🎤 merhaba dünya');
    expect(messageLine('[Voice 1: abc]')).toBe('🎤 Voice message');
  });

  it('a video and a file', () => {
    expect(messageLine('[Video 1: /tmp/x/clip.mov]')).toBe('🎥 Video');
    expect(messageLine('[Picture 1: /tmp/x/report.pdf]')).toBe('📄 report.pdf');
  });

  it('a dropped bare path in front of his words', () => {
    expect(messageLine(`${PIC} bu ne`)).toBe('📷 bu ne');
    expect(messageLine(`${PIC}`)).toBe('📷 Photo');
  });

  it('drops reply and about headers, their quotes and server tags', () => {
    expect(messageLine('[Reply to Claude]\n> eski cevap\nbunu yap')).toBe('bunu yap');
    expect(messageLine('<owner-msg>selam nasılsın</owner-msg>')).toBe('selam nasılsın');
  });

  it('passes a clean line through unchanged (idempotent)', () => {
    expect(messageLine('Checkout redesign')).toBe('Checkout redesign');
    expect(messageLine(messageLine(`[Picture 1: ${PIC}]\nbak`))).toBe('📷 bak');
  });

  it('clips to max', () => {
    expect(messageLine('a'.repeat(50), 10)).toBe(`${'a'.repeat(9)}…`);
  });

  it('non-strings are empty', () => {
    expect(messageLine(undefined)).toBe('');
    expect(messagePreview(null)).toEqual({ words: '', media: null, count: 0 });
  });

  it('markdown reads as words: bold, inline code, links and fences go (owner 2026-12-17)', () => {
    expect(messageLine('Yeni sürümün başlaması için uygulamayı **⌘Q ile kapatıp yeniden açman** yeterli.'))
      .toBe('Yeni sürümün başlaması için uygulamayı ⌘Q ile kapatıp yeniden açman yeterli.');
    expect(messageLine("**Ali Rıza Hoca'ya kapanış mesajı gitti.** Senin metninle")).toBe("Ali Rıza Hoca'ya kapanış mesajı gitti. Senin metninle");
    expect(messageLine('Run `npm test` and see [the docs](https://x.dev/a).')).toBe('Run npm test and see the docs.');
    expect(messageLine('## Plan\n- one *thing*\n1. two')).toBe('Plan one thing two');
    expect(messageLine('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
  });

  it('a bare fence reads as Code, never ```', () => {
    expect(messageLine('```')).toBe('Code');
  });

  it('a lone star, snake_case and a clipped open bold stay readable', () => {
    expect(messageLine('a * b and snake_case and __init__')).toBe('a * b and snake_case and __init__');
    expect(messageLine('**kapatıp yeniden aç…')).toBe('kapatıp yeniden aç…');
  });
});
