import { Marked, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { SANITIZE_CONFIG } from '../../../lib/markdownSanitize';

/**
 * A question's "why" (its `description`) as LIGHT markdown (owner 2026-11-26, "bu sorulardaki
 * formatsız alt mesaj okumayı çok zorlaştırıyor": a "Sorun:" sentence and six "- " lines read as
 * one grey wall). Paragraphs, "- " / "1." lists, **bold**, *italic*, `code` and line breaks; a
 * heading reads as a bold paragraph; a link reads as its words (the card is not a page to leave);
 * an image reads as its alt text; raw HTML reads as the text it is. Its own `Marked` instance, so
 * the chat's global extensions and options never change what a card shows.
 */
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    heading({ tokens }: Tokens.Heading) { return `<p><strong>${this.parser.parseInline(tokens)}</strong></p>\n`; },
    link({ tokens }: Tokens.Link) { return this.parser.parseInline(tokens); },
    image({ text }: Tokens.Image) { return escapeHtml(text); },
    html({ text }: Tokens.HTML | Tokens.Tag) { return escapeHtml(text); },
    hr() { return ''; },
  },
});

/** A plain line written straight after a list ("- a\n- b\nClosing words") is its own paragraph,
 *  not a lazy continuation of the last item: agents write one line per item, never wrapped. */
export function separateListEnds(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const item = /^\s*(?:[-*+]|\d+[.)])\s+/;
  const out: string[] = [];
  lines.forEach((line, i) => {
    const prev = lines[i - 1];
    if (i > 0 && prev !== undefined && item.test(prev) && line.trim() !== '' && !item.test(line) && !/^\s/.test(line)) out.push('');
    out.push(line);
  });
  return out.join('\n');
}

/** The markup BEFORE sanitizing (pure, testable without a DOM). */
export function descriptionMarkup(text: string): string {
  return md.parse(separateListEnds(text), { async: false }) as string;
}

/** Only what light markdown makes; everything else keeps its words and loses its tag. */
const ALLOWED_TAGS = ['p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'code', 'pre', 'del', 's'];

/** The description as safe HTML: the chat's sanitizer, narrowed to light markdown's tags. */
export function descriptionHtml(text: string): string {
  return DOMPurify.sanitize(descriptionMarkup(text), { ...SANITIZE_CONFIG, ALLOWED_TAGS, ALLOWED_ATTR: ['start'] }) as unknown as string;
}
