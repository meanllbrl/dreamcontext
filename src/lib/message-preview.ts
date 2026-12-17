/**
 * ONE line that stands for a message wherever it is summarised: a chat's or a tab's name, the
 * notch and phone notice, the Mac notification, a chat row's preview (owner 2026-12-14: a notice
 * read `[Picture 1: /Users/mehmetnuraydin/projects/drea…` with a `[` for its avatar).
 *
 * Root: every summary cut the message's RAW text, and the raw text holds what the composer and
 * the server write around his words: `[Picture N: <path>]`, `[Video N: <path>]`, `[Voice N: <ref>]`
 * lines, `[About …]` / `[Reply …]` headers, a picked element's block, `<voice-take>` /
 * `<owner-msg>` style tags, a dropped file's bare absolute path. This renders them as people read
 * them in Telegram or iMessage: a picture is `📷 Photo` (or `📷 <his words>`), a video `🎥 Video`,
 * a voice note `🎤 Voice message` (or its spoken words), any other file its name; never a path.
 *
 * Pure, no Node imports: the server (`chat-registry.ts`, `transcript-sessions.ts`) and the
 * dashboard (phone rows, the in-app notice) share it. English copy (the app's UI language).
 */

export type PreviewMediaKind = 'picture' | 'video' | 'voice' | 'file';
export interface PreviewMedia { kind: PreviewMediaKind; path?: string; name?: string }
export interface MessagePreview {
  /** His own words, one line, with every marker, tag and path taken out. */
  words: string;
  /** The first thing attached, or null. */
  media: PreviewMedia | null;
  /** How many things were attached. */
  count: number;
}

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?|avif|svg)$/i;
const VIDEO_EXT = /\.(?:mp4|mov|m4v|webm|mkv|avi)$/i;
const AUDIO_EXT = /\.(?:m4a|mp3|wav|ogg|oga|opus|aac|flac|webm)$/i;

/** `[Picture N: <path>]`, `[Video N: <path>]`, `[Voice N: <ref>]` (a quoted path may hold spaces). */
const ATTACH_RE = /\[(Picture|Video|Voice|File) \d+: ('(?:[^']|'\\'')*'|[^\n\]]+)\]/g;
/** The headers the app writes above his words: `[About …]`, `[Reply …]`, `[On page …]`. */
const HEADER_LINE_RE = /^\[(?:About|Reply|On page)\b[^\n\]]*\][ \t]*$/gm;
/** The quoted lines a reply header carries under it. */
const QUOTE_LINE_RE = /^(?:>[^\n]*|quote:[^\n]*)$/gm;
/** A picked element's whole block (the owner's Inspect pick). */
const ELEMENT_BLOCK_RE = /^\[Selected element[^\n]*\]\n(?:(?:page|selector|element|text|react|box|picture): [^\n]*(?:\n|$))*/gm;
/** A pasted block: its words are not his message's subject. */
const PASTED_RE = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content>|$)/gi;
/** Server and composer tags (`<voice-take ref=…>`, `<owner-msg>`, `<dc-browser …/>`): the tag goes,
 *  any words inside stay. */
const TAG_RE = /<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g;
/** A bare path on a line of its own, or leading his words (a Telegram or composer drop). */
const BARE_PATH_LINE_RE = /^[ \t]*('(?:\/|~\/)[^'\n]+'|(?:\/|~\/)\S+)[ \t]*$/gm;
const LEADING_PATH_RE = /^((?:\/|~\/)[^\s]+)\s+/;

/**
 * Markdown read as words (owner 2026-12-17: a chat row showed `**⌘Q ile kapatıp…**` and a bare
 * ``` ). Only what is plainly a mark goes: fence lines, heading and list markers, bold, strike,
 * inline code ticks, a link's or image's address. A single `*` inside words (`a * b`) and every
 * `_` (`snake_case`, `__init__`) stay.
 */
function plainMarkdown(text: string): string {
  return text
    .replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, '\n')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\((?:[^)\n]*)\)/g, '$1')
    .replace(/\*\*|~~/g, '')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]*?\S)\*(?=[\s).,!?:;]|$)/gm, '$1$2')
    .replace(/`+([^`\n]*)`+/g, '$1')
    .replace(/`+/g, '');
}

const unquote = (p: string) => (p.length > 1 && p.startsWith("'") && p.endsWith("'") ? p.slice(1, -1).replace(/'\\''/g, "'") : p);
const baseName = (p: string) => p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;

function mediaOfPath(path: string): PreviewMedia {
  if (IMAGE_EXT.test(path)) return { kind: 'picture', path };
  if (VIDEO_EXT.test(path)) return { kind: 'video', path };
  if (AUDIO_EXT.test(path)) return { kind: 'voice', path };
  return { kind: 'file', path, name: baseName(path) };
}

/** A path-looking token that is a real file reference (has a folder and an extension). */
const looksLikeFile = (p: string) => /\/[^/\s]+\.[A-Za-z0-9]{1,6}$/.test(p);

/** The parts of a message a summary shows: his words, and what he attached. */
export function messagePreview(raw: unknown): MessagePreview {
  if (typeof raw !== 'string' || !raw) return { words: '', media: null, count: 0 };
  const found: PreviewMedia[] = [];
  let text = raw
    .replace(PASTED_RE, ' ')
    .replace(ELEMENT_BLOCK_RE, () => { found.push({ kind: 'picture' }); return '\n'; })
    .replace(ATTACH_RE, (_m, kind: string, value: string) => {
      const v = unquote(value.trim());
      found.push(kind === 'Voice' ? { kind: 'voice' } : kind === 'Video' ? { kind: 'video', path: v } : mediaOfPath(v));
      return '\n';
    })
    .replace(TAG_RE, ' ')
    .replace(HEADER_LINE_RE, '\n')
    .replace(QUOTE_LINE_RE, '\n')
    .replace(BARE_PATH_LINE_RE, (m, p: string) => {
      const v = unquote(p.trim());
      if (!looksLikeFile(v)) return m;
      found.push(mediaOfPath(v));
      return '\n';
    });
  // A dropped file's path in front of his words ("/Users/…/shot.png what is this").
  for (;;) {
    const t = text.trimStart();
    const m = LEADING_PATH_RE.exec(t);
    if (!m || !looksLikeFile(m[1])) break;
    found.push(mediaOfPath(m[1]));
    text = t.slice(m[0].length);
  }
  // A lone element pick with no picture of its own stays a pick, not a photo.
  const media = found.find((f) => f.kind !== 'picture' || f.path) ?? found[0] ?? null;
  return { words: plainMarkdown(text).replace(/\s+/g, ' ').trim(), media, count: found.length };
}

const ICON: Record<PreviewMediaKind, string> = { picture: '📷', video: '🎥', voice: '🎤', file: '📄' };

function mediaLabel(m: PreviewMedia, count: number): string {
  if (m.kind === 'file') return m.name || 'File';
  if (m.kind === 'voice') return 'Voice message';
  if (m.kind === 'video') return count > 1 ? `${count} videos` : 'Video';
  return count > 1 ? `${count} photos` : 'Photo';
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * The one-line summary of a message, at most `max` characters: his words, led by the icon of
 * what he attached (`📷 Look at this`), or the attachment alone (`📷 Photo`, `🎤 Voice message`,
 * `📄 report.pdf`). '' when the message holds nothing to show. Idempotent: a clean line passes
 * through unchanged.
 */
export function messageLine(raw: unknown, max = 120): string {
  const p = messagePreview(raw);
  // A reply that was only a code block (its fences gone, nothing left): say so, never a bare ```.
  if (!p.media) return clip(p.words || (typeof raw === 'string' && /^[ \t]*(?:```|~~~)/m.test(raw) ? 'Code' : ''), max);
  const icon = ICON[p.media.kind];
  if (p.words) return clip(p.media.kind === 'file' ? `${icon} ${p.media.name} · ${p.words}` : `${icon} ${p.words}`, max);
  return clip(`${icon} ${mediaLabel(p.media, p.count)}`, max);
}
