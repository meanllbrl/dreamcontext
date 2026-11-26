import { describe, expect, it } from 'vitest';
import { descriptionMarkup, separateListEnds } from '../../dashboard/src/components/sleepy/chat/surveyDescription';

/** The owner's screenshot case (2026-11-26), in fictional words: one "Sorun:" sentence, six
 *  "- " lines and a closing sentence, written one line each with no blank lines. */
const WALL = [
  'Sorun: acme-storefront ödeme sayfası iki farklı fiyat gösteriyor, Kerem iki kez sordu.',
  '- Sepet fiyatı KDV dahil',
  '- Ödeme adımı KDV hariç',
  '- Kupon iki kez düşülüyor',
  '- Mobilde toplam satırı yok',
  '- `price.ts` iki yuvarlama yapıyor',
  '- Test yalnız TL kuruyor',
  'Plan: tek fiyat kaynağı, **bugün** birleştirilir.',
].join('\n');

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

describe('a question description reads as light markdown (soru-karti, owner 2026-11-26)', () => {
  it('the screenshot wall becomes a sentence, a real 6-item list and a closing paragraph', () => {
    const html = descriptionMarkup(WALL);
    expect(html.trim().startsWith('<p>Sorun:')).toBe(true);
    expect(count(html, /<ul>/g)).toBe(1);
    expect(count(html, /<li>/g)).toBe(6);
    expect(html).toMatch(/<\/ul>\s*<p>Plan:/);
    expect(html).toContain('<code>price.ts</code>');
    expect(html).toContain('<strong>bugün</strong>');
  });

  it('a closing line straight after a list is its own paragraph, not the last item', () => {
    expect(separateListEnds('- a\n- b\nEnd')).toBe('- a\n- b\n\nEnd');
    expect(separateListEnds('- a\n  wrapped')).toBe('- a\n  wrapped');
    expect(separateListEnds('one\ntwo')).toBe('one\ntwo');
  });

  it('a heading reads as a bold paragraph', () => {
    expect(descriptionMarkup('## Why').trim()).toBe('<p><strong>Why</strong></p>');
  });

  it('a link reads as its words, an image as its alt text', () => {
    const html = descriptionMarkup('See [the docs](https://example.com) ![a chart](x.png)');
    expect(html).not.toMatch(/<a |<img /);
    expect(html).toContain('the docs');
    expect(html).toContain('a chart');
  });

  it('raw HTML reads as the text it is', () => {
    const html = descriptionMarkup('<script>alert(1)</script>\n\nok <b onclick="x">b</b>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('onclick="x">');
  });

  it('single line breaks inside a paragraph stay breaks (agents write one thought per line)', () => {
    expect(descriptionMarkup('one\ntwo')).toContain('one<br>two');
  });
});
