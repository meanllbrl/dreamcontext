/**
 * What the egress judge can look into (plan izin-genis C4, D5, D6). Pure: bytes in, no file read.
 *
 * The very bytes that are about to go are sorted by what they ARE (magic bytes, never the name): a
 * picture or a PDF goes to the judge as it is, a text file as text. Anything it could not really
 * see (a clip, sound, an archive, a spreadsheet, a locked PDF or one carrying other files, a picture
 * far larger than the model reads, a text with hidden characters) is `files`: a grant of its own,
 * asked once per person, never decided by a judge. A text file that holds a key, in any common
 * encoding and whether or not the judge can read it, adds `secret` here in code (SG2).
 */
import { inflateSync } from 'node:zlib';
import { HIDDEN_CHARS, hasHiddenChars } from '../hidden-chars.js';
import { redactSecrets } from '../telegram/format.js';
import type { JudgeFile } from './judge.js';

/**
 * The model reads a picture at up to 2,576 px on its long edge and about 3.75 MP, and scales a
 * larger one down (Anthropic's vision docs, 2025-12). Up to twice that a 2x screenshot is still
 * legible; past it small text is lost, so nobody looked.
 */
const IMAGE_EDGE_MAX = 5_152;
const IMAGE_AREA_MAX = 15_000_000;
/** The API takes 5 MB of base64 per picture. */
const IMAGE_BYTES_MAX = 3_700_000;
/** Past 20 pictures the API takes only small ones. */
const IMAGES_MAX = 20;
const PDF_PAGES_MAX = 30;
const PDF_BYTES_MAX = 10_000_000;
/** Everything one judge is sent (the API takes 32 MB of request, base64 included). */
const TOTAL_BYTES_MAX = 20_000_000;
/** What unpacking one PDF may produce: a packed bomb is a file nobody can check. */
const PDF_UNPACKED_MAX = 32_000_000;

/** What the judge gets, what code found, and the names behind each finding. */
export interface JudgeFiles {
  content: JudgeFile[];
  named: ('files' | 'secret')[];
  unread: string[];
  secretIn: string[];
}

type Size = { w: number; h: number };

function pngSize(b: Buffer): Size | null {
  return b.length >= 24 && b.toString('latin1', 12, 16) === 'IHDR' ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null;
}

function jpegSize(b: Buffer): Size | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    // A start-of-frame marker holds the size (C4, C8 and CC are not frames).
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function webpSize(b: Buffer): Size | null {
  if (b.length < 30) return null;
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return (b[20] & 0x02) ? null : { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1 }; }
  return null;
}

function imageOf(b: Buffer): { mediaType: 'image/png' | 'image/jpeg' | 'image/webp'; size: Size | null } | null {
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return { mediaType: 'image/png', size: b.includes('acTL', 8, 'latin1') ? null : pngSize(b) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mediaType: 'image/jpeg', size: jpegSize(b) };
  if (b.length > 16 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return { mediaType: 'image/webp', size: webpSize(b) };
  return null;
}

const legible = (s: Size | null): boolean => !!s && s.w > 0 && s.h > 0 && Math.max(s.w, s.h) <= IMAGE_EDGE_MAX && s.w * s.h <= IMAGE_AREA_MAX;

/** Names a PDF uses for a lock, a file inside it, or a script: written plainly or with `#xx`. */
const PDF_CLOSED = /\/(?:Encrypt|EmbeddedFiles?|Filespec|JavaScript|RichMedia|Launch)(?![A-Za-z])/;

/** A PDF whose every page the judge can read: not locked, carrying no other file, few enough pages. */
function readablePdf(b: Buffer): boolean {
  if (b.length > PDF_BYTES_MAX) return false;
  const raw = b.toString('latin1');
  const parts = [raw];
  // Newer PDFs keep their objects (pages, attachments) inside packed streams.
  let unpacked = 0;
  for (const m of raw.matchAll(/\/Type\s*\/ObjStm[\s\S]{0,400}?stream\r?\n/g)) {
    const from = (m.index ?? 0) + m[0].length;
    try {
      const out = inflateSync(b.subarray(from), { maxOutputLength: PDF_UNPACKED_MAX - unpacked });
      unpacked += out.length;
      parts.push(out.toString('latin1'));
    } catch { return false; }
  }
  const text = parts.join('\n').replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  if (PDF_CLOSED.test(text)) return false;
  const pages = (text.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
  return pages > 0 && pages <= PDF_PAGES_MAX;
}

/** A spreadsheet by its name: rows of data nobody reads through (the owner's own row says so). */
const SHEET_NAME = /\.(?:csv|tsv|tab)$/i;
const EMOJI_JOIN = /(?<=[\p{Extended_Pictographic}\u{fe0f}\u{1f3fb}-\u{1f3ff}])\u{200d}(?=\p{Extended_Pictographic})/gu;

/** Bytes that are plain text as anybody sees them; null when they are not, or hide something. */
function plainText(b: Buffer): string | null {
  let s: string;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return null; }
  s = s.replace(/^\u{feff}/u, '').replace(/\r\n/g, '\n');
  return hasHiddenChars(s.replace(EMOJI_JOIN, '')) || /[\u{e0000}-\u{e007f}]/u.test(s) ? null : s;
}

/** A terminal's colour, cursor and link codes. */
const TERMINAL = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\^_]/g;
const UNSEEN = new RegExp(`[${HIDDEN_CHARS}\\ufe00-\\ufe0f\\u{e0000}-\\u{e007f}]`, 'gu');
/** How much of a file tells text from anything else. */
const HEAD = 65_536;

/** Any text as loosely as it can be read (UTF-8, UTF-16, or a one-byte alphabet, whose plain letters
 *  UTF-8 reads too); null for bytes that are no text at all: a clip, sound, an archive. */
function looseText(b: Buffer): string | null {
  const head = b.subarray(0, HEAD);
  const nul = [0, 0];
  for (let i = 0; i < head.length; i++) if (head[i] === 0) nul[i % 2]++;
  const half = head.length / 2;
  const wide = (head[0] === 0xff && head[1] === 0xfe) || (nul[1] > half * 0.3 && nul[0] < half * 0.05) ? 'utf-16le'
    : (head[0] === 0xfe && head[1] === 0xff) || (nul[0] > half * 0.3 && nul[1] < half * 0.05) ? 'utf-16be' : null;
  const s = new TextDecoder(wide ?? 'utf-8').decode(b);
  const odd = s.slice(0, HEAD).match(/[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/g)?.length ?? 0;
  return odd > Math.min(s.length, HEAD) * 0.02 ? null : s;
}

/** Does a file hold a key somebody could read out of it? Codes and characters nobody sees are taken
 *  out both ways (closed up, and as a gap), so neither one inside a key nor one beside it hides it. */
function holdsKey(b: Buffer): boolean {
  const s = looseText(b);
  if (s === null) return false;
  const seen = new Set(['', ' '].map((by) => s.replace(TERMINAL, by).replace(UNSEEN, by)));
  return [...seen].some((t) => redactSecrets(t) !== t);
}

/** The files as the judge gets them. `textRoom`: what its window still holds after the draft. */
export function judgeFiles(files: readonly { name: string; data: Buffer | Uint8Array }[], textRoom: number): JudgeFiles {
  const out: JudgeFiles = { content: [], named: [], unread: [], secretIn: [] };
  let bytes = 0;
  let images = 0;
  let room = textRoom;
  const readable = (name: string, b: Buffer): JudgeFile | null => {
    const img = imageOf(b);
    const pdf = !img && b.toString('latin1', 0, 5) === '%PDF-';
    const page = pdf && readablePdf(b);
    // Looked at for keys whatever its size, kind or encoding: this check needs no judge, and comes
    // before anything that could call the file unread.
    if (!img && !page && holdsKey(b)) out.secretIn.push(name);
    if (bytes + b.length > TOTAL_BYTES_MAX) return null;
    if (img) {
      if (images >= IMAGES_MAX || b.length > IMAGE_BYTES_MAX || !legible(img.size)) return null;
      images++;
      return { name, kind: 'image', mediaType: img.mediaType, data: b.toString('base64') };
    }
    if (pdf) return page ? { name, kind: 'pdf', data: b.toString('base64') } : null;
    const text = plainText(b);
    if (text === null) return null;
    if (SHEET_NAME.test(name) || text.length > room) return null;
    room -= text.length;
    return { name, kind: 'text', text };
  };
  for (const f of files) {
    const b = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const got = readable(f.name, b);
    if (got) { out.content.push(got); bytes += b.length; } else out.unread.push(f.name);
  }
  if (out.unread.length) out.named.push('files');
  if (out.secretIn.length) out.named.push('secret');
  return out;
}
