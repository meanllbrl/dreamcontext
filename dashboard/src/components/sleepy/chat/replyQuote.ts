/**
 * What a reply's quote shows of the message it answers (owner 2026-12-13: "dosya olduğu zaman,
 * bir fotoğraf olduğu zaman referans numarasından neye cevap verdiğini anlayamıyorsun"). The
 * head above a Super answer cut the message's raw first line, so a message that opened with a
 * picture read `[Picture 1: /Users/…`. Root fix: the quote is read by the SAME parsers that draw
 * his bubble (the folded files, the picture lines, a picked element's block, card mentions, a
 * board-comments tag), plus the video and voice lines and the dictation block, so no marker, path
 * or ref ever reaches it. Pure; the Mac and the phone draw it with one component.
 *
 * `media` is the FIRST thing he attached (the bubble's order: the files folded at the top, then
 * each line where it stood); `count` how many there were; `words` his words alone, one line.
 */
import { inlineMediaKind, inlineRuns, splitCommentsTag, splitUserBoardRefs, splitUserMediaAndPictures } from './chatEntities';

export type QuoteMediaKind = 'picture' | 'video' | 'voice' | 'file';
export interface QuoteMedia {
  kind: QuoteMediaKind;
  /** The file, for a picture's or a video's preview (absent on a voice note). */
  path?: string;
}
export interface ReplyQuote { words: string; media: QuoteMedia | null; count: number }

/** `[Picture N: <path>]`, `[Video N: <path>]`, `[Voice N: <ref>]` on a line of their own (composerScratch). */
const ATTACH_LINE_RE = /^\[(Picture|Video|Voice) \d+: ('(?:[^']|'\\'')*'|[^\n\]]+)\]$/gm;
/** The block an agent sees beside a dictated message (voiceLog `voiceTakeBlock`). */
const VOICE_TAKE_RE = /<voice-take\b[^>\n]{0,300}>/g;

const unquote = (p: string) => (p.length > 1 && p.startsWith("'") && p.endsWith("'") ? p.slice(1, -1).replace(/'\\''/g, "'") : p);

function mediaOfPath(path: string): QuoteMedia {
  const kind = inlineMediaKind(path);
  return { kind: kind === 'image' ? 'picture' : kind === 'video' ? 'video' : kind === 'audio' ? 'voice' : 'file', path };
}

export function replyQuote(raw: string): ReplyQuote {
  let text = raw.replace(VOICE_TAKE_RE, '');
  const tagged = splitCommentsTag(text);
  // A Studio send with no words of his: the quote names what he sent (the card is not text).
  if (tagged) text = tagged.text || (tagged.studio ? `${tagged.ids.length === 1 ? '1 comment' : `${tagged.ids.length} comments`}${tagged.studio.title ? ` · ${tagged.studio.title}` : ''}` : '');
  text = splitUserBoardRefs(text).text;
  const { text: body, media: folded } = splitUserMediaAndPictures(text);
  const found: QuoteMedia[] = folded.map(mediaOfPath);
  for (const m of body.matchAll(ATTACH_LINE_RE)) {
    const value = unquote(m[2].trim());
    // A picture chip can hold any file (a PDF dropped on the composer): its extension decides.
    // A quoted path the folded-file pass already took counts once.
    if (m[1] !== 'Voice' && found.some((f) => f.path === value)) continue;
    found.push(m[1] === 'Voice' ? { kind: 'voice' } : m[1] === 'Video' ? { kind: 'video', path: value } : mediaOfPath(value));
  }
  // Video and voice lines go here; picture lines, element blocks and card mentions go through
  // the bubble's own runs, which keep only his words (a card reads as its title).
  const rest = body.replace(/^\[(?:Video|Voice) \d+: [^\n]*\]$/gm, '\n');
  const runs = inlineRuns(rest);
  let words = rest;
  if (runs) {
    words = runs.map((r) => (r.kind === 'text' ? r.text : r.kind === 'card' ? (r.title || '') : ' ')).join('');
    // A picked element with its picture and nothing else attached: that picture is the preview.
    if (!found.length) {
      const el = runs.find((r) => r.kind === 'element' && r.path);
      if (el && el.kind === 'element' && el.path) found.push({ kind: 'picture', path: el.path });
    }
  }
  return { words: words.replace(/\s+/g, ' ').trim(), media: found[0] ?? null, count: found.length };
}
