/**
 * The chat info sheet's Shared list (plan pwa-liquid-glass C2b, D24): what this chat's LOADED
 * transcript holds, split into Media, Files, Voice and Links, newest first. Pure and client-side:
 * no route, nothing the transcript does not already carry.
 *
 * - Media: pictures, clips and sounds an answer or the owner showed (a Markdown image, a path in
 *   backticks or a `present` block naming a media file).
 * - Files: every other file path an answer named in backticks (the Mac's path chips).
 * - Voice: the owner's own voice messages (`voiceTake`).
 * - Links: web addresses in an answer. Only `https:` and loopback `http:` are links; `javascript:`,
 *   `data:`, `file:` and every other scheme stay text, so a tap never runs anything.
 */

export interface SharedItemInput {
  kind: string;
  id: string;
  text?: string;
  ts?: number;
  voiceTake?: { ref: string };
}

export interface SharedEntry { id: string; itemId: string; ts: number; value: string }

export interface SharedLists {
  media: SharedEntry[];
  files: SharedEntry[];
  voice: SharedEntry[];
  links: SharedEntry[];
}

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|avif|heic|svg|mp4|mov|m4v|webm|mp3|m4a|wav|ogg|aac)$/i;
const FILE_EXT = /\.[a-z0-9]{1,8}$/i;

/** True for an address the phone may open as a link (https, or http on this machine). */
export function linkableUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol === 'https:') return !!u.hostname;
  if (u.protocol === 'http:') return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  return false;
}

/** A path-looking token: a relative or absolute path with a file extension, no spaces, no scheme. */
function pathLike(s: string): boolean {
  const v = s.trim();
  if (!v || /\s/.test(v) || /^[a-z][a-z0-9+.-]*:/i.test(v)) return false;
  return FILE_EXT.test(v) && (v.includes('/') || /^[\w.-]+\.[a-z0-9]{1,8}$/i.test(v));
}

/** Trailing punctuation a sentence leaves on an address. */
function trimUrl(u: string): string {
  return u.replace(/[).,;:!?\]'"]+$/, '');
}

export function sharedOf(items: readonly SharedItemInput[]): SharedLists {
  const out: SharedLists = { media: [], files: [], voice: [], links: [] };
  const seen = { media: new Set<string>(), files: new Set<string>(), links: new Set<string>() };
  const add = (list: 'media' | 'files' | 'links', value: string, it: SharedItemInput) => {
    if (seen[list].has(value)) return;
    seen[list].add(value);
    out[list].push({ id: `${list}:${it.id}:${value}`, itemId: it.id, ts: it.ts ?? 0, value });
  };
  for (const it of items) {
    if (it.kind === 'user' && it.voiceTake?.ref) {
      out.voice.push({ id: `voice:${it.id}`, itemId: it.id, ts: it.ts ?? 0, value: it.text ?? '' });
    }
    const text = it.text ?? '';
    if (!text || (it.kind !== 'text' && it.kind !== 'user')) continue;
    // Markdown images: ![alt](path or url)
    for (const m of text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const v = m[1];
      if (MEDIA_EXT.test(v) && (pathLike(v) || linkableUrl(v))) add('media', v, it);
    }
    if (it.kind !== 'text') continue;
    // Paths in backticks: the Mac's path chips.
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const v = m[1].trim();
      if (!pathLike(v)) continue;
      add(MEDIA_EXT.test(v) ? 'media' : 'files', v, it);
    }
    // Present blocks name their files one per line.
    for (const m of text.matchAll(/```(?:present|dream-present)\n([\s\S]*?)```/g)) {
      for (const line of m[1].split('\n')) {
        const v = line.trim();
        if (pathLike(v)) add(MEDIA_EXT.test(v) ? 'media' : 'files', v, it);
      }
    }
    // Web addresses, outside Markdown image syntax.
    const noImages = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
    for (const m of noImages.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>`]+/gi)) {
      const v = trimUrl(m[0]);
      if (linkableUrl(v)) add('links', v, it);
    }
  }
  const newest = (a: SharedEntry, b: SharedEntry) => b.ts - a.ts;
  out.media.sort(newest); out.files.sort(newest); out.voice.sort(newest); out.links.sort(newest);
  return out;
}
