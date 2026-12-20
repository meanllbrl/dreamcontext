/**
 * Plain card text with links in it: the ONE tokenizer behind a card's one-line words (a run
 * card's `why`, a secret field's `hint`, a checklist item's `hint`). A `[label](url)` and a bare
 * `https://…` become a link; everything else stays text. Only `https://` and `http://localhost`
 * (or 127.0.0.1) are links, so `javascript:`, `file:`, plain `http://example.com` and the like
 * keep their words and lose the link. The click itself is the document-level handler in
 * `externalLinks.ts`, which hands the URL to the default browser.
 */

export type LinkPart = { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string };

/** A URL a card may link to: https, or http on loopback. Returns the cleaned URL or null. */
export function linkableUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url.hostname ? url.href : null;
  if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return url.href;
  return null;
}

const TOKEN = /\[([^\]\n]+)\]\((\S+?)\)|(https?:\/\/[^\s<>()\[\]]+)/g;
const TRAILING = /[.,;:!?'"]+$/;

export function linkParts(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let at = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === 'text') last.text += s;
    else parts.push({ kind: 'text', text: s });
  };
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    pushText(text.slice(at, start));
    at = start + m[0].length;
    if (m[1] !== undefined) {
      const href = linkableUrl(m[2] ?? '');
      if (href) parts.push({ kind: 'link', text: m[1], href });
      else pushText(m[0]);
    } else {
      const bare = (m[3] ?? '').replace(TRAILING, '');
      const tail = (m[3] ?? '').slice(bare.length);
      const href = linkableUrl(bare);
      if (href) { parts.push({ kind: 'link', text: bare, href }); pushText(tail); }
      else pushText(m[0]);
    }
  }
  pushText(text.slice(at));
  return parts;
}
