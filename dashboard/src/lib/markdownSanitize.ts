import DOMPurify from 'dompurify';
import { renderMarkdownBlock } from './markdownBlocks';

/**
 * The one sanitizer for every place page text becomes HTML (knowledge-jakob C8): the reader
 * (`MarkdownPreview`) and every widget of the Knowledge editor (tables, images, mermaid hosts).
 * Page content is untrusted: agents and teammates (git sync) write it.
 *
 * DOMPurify's own default URI rule plus one alternative: a Windows drive path (`C:/…`,
 * `C:\…`). Without it `C:` reads as an unknown scheme and the href/src of every absolute
 * Windows path is dropped, so `[clip](C:/Users/me/out.webm)` lands as dead text that the
 * chat's media and path passes never see. A drive letter can't name a script scheme.
 */
export const SANITIZE_CONFIG = {
  // eslint-disable-next-line no-useless-escape
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|[a-z]:[\\/]|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

/** Sanitize HTML that came from page text. */
export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, SANITIZE_CONFIG) as unknown as string;
}

/** One markdown block (a table, an image line, a fence) → safe HTML. */
export function renderSafeMarkdown(markdown: string): string {
  return sanitizeHtml(renderMarkdownBlock(markdown));
}

/**
 * Whether a link may be opened from page text (C8): `http(s)`, `mailto`, or a relative path
 * (an asset next to the page). Anything else (`javascript:`, `data:`, `file:`, `vbscript:`…)
 * stays inert text. Wikilinks never reach here: they are resolved by name, not by URL.
 */
export function isOpenableHref(href: string): boolean {
  const h = href.trim();
  if (!h) return false;
  if (/^(https?:|mailto:)/i.test(h)) return true;
  // A scheme of any other kind is refused; `//host` is a remote URL in disguise.
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return false;
  return true;
}
