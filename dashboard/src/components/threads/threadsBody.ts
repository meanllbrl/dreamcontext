import { marked, type Token } from 'marked';
// The lexer here must read text the way the renderer does, `==highlight==` included.
import '../../lib/markdownMark';
import { splitPictureParts } from '../sleepy/chat/chatEntities';
import { MAX_HTML_BYTES, MAX_HTMLS_PER_MESSAGE } from '../sleepy/chat/chatActions';
import { blockWords, drawingLines, postPieces } from '../../../../src/lib/threads/post-blocks.js';
import type { MentionRow } from './threadsModel';

/**
 * A Threads body (plan threads, C1: a post is DATA). Every Threads surface draws a body through
 * {@link threadsParts}, and only there: the feed, the thread's post, its replies, the owner's
 * lines and a run's entries (all of them through `ThreadPostMessage`).
 *
 * What counts as code and what counts as a tag is decided by `marked`'s own lexer, never by a
 * regex of ours: a regex split disagrees with marked on the edges (a `~~~` pair in the middle of
 * a line is not a fence; `` \` `` is a plain backtick, not a code span), and each disagreement
 * was a tag reaching the page. Here every `html` token marked finds, block or inline, is written
 * back as escaped text, and the result is lexed again until marked finds none; if that does not
 * settle in a few rounds, every `<` is escaped. A raw tag therefore never reaches the renderer.
 */

type Node = Token & {
  tokens?: Token[];
  items?: Token[];
  header?: { tokens: Token[] }[];
  rows?: { tokens: Token[] }[][];
};

const lex = (md: string): Token[] => marked.lexer(md, { ...marked.defaults, gfm: true, breaks: true });

function children(t: Node): Token[] {
  if (t.type === 'table') {
    return [...(t.header ?? []).flatMap((c) => c.tokens), ...(t.rows ?? []).flat().flatMap((c) => c.tokens)];
  }
  if (t.type === 'list') return t.items ?? [];
  return t.tokens ?? [];
}

function anyToken(t: Node, pred: (t: Node) => boolean): boolean {
  return pred(t) || children(t).some((k) => anyToken(k as Node, pred));
}

function collect(t: Node, pred: (t: Node) => boolean, out: Node[]): Node[] {
  if (pred(t)) out.push(t);
  for (const k of children(t)) collect(k as Node, pred, out);
  return out;
}

interface Pass {
  /** The tokens this pass rewrites. */
  wanted(t: Node): boolean;
  /** A wanted token's new source. */
  leaf(t: Node): string;
  /** A token whose children cannot be placed in its source. */
  fallback(raw: string): string;
}

/** A token's source with each wanted token under it rewritten, the rest byte for byte. */
function rewrite(t: Node, pass: Pass): string {
  if (!anyToken(t, pass.wanted)) return t.raw;
  if (pass.wanted(t)) return pass.leaf(t);
  let out = '';
  let at = 0;
  for (const k of children(t)) {
    if (!k.raw) continue;
    const i = t.raw.indexOf(k.raw, at);
    if (i < 0) return pass.fallback(t.raw);
    out += t.raw.slice(at, i) + rewrite(k as Node, pass);
    at = i + k.raw.length;
  }
  return out + t.raw.slice(at);
}

function run(md: string, pass: Pass): string {
  let toks: Token[];
  try { toks = lex(md); } catch { return pass.fallback(md); }
  if (toks.map((t) => t.raw).join('') !== md) return pass.fallback(md);
  return toks.map((t) => rewrite(t as Node, pass)).join('');
}

/** Every `html` token marked finds in `md`, read whole AND block by block (MarkdownPreview
 *  renders each top-level block on its own). A lexer that throws counts as "unsafe". */
function htmlTokens(md: string): string[] | null {
  try {
    const whole = lex(md);
    const found: Node[] = [];
    for (const t of whole) {
      collect(t as Node, (n) => n.type === 'html', found);
      if (t.type !== 'space' && t.raw && t.raw !== md) for (const b of lex(t.raw)) collect(b as Node, (n) => n.type === 'html', found);
    }
    return found.map((n) => n.raw);
  } catch {
    return null;
  }
}

const escapeAll = (s: string) => s.replace(/</g, '&lt;');

const AS_DATA: Pass = {
  wanted: (t) => t.type === 'html',
  // The backtick too: a tag's backtick, once the tag is text, must not pair with a later one.
  leaf: (t) => t.raw.replace(/</g, '&lt;').replace(/`/g, '&#96;'),
  fallback: escapeAll,
};

/** `md` with every raw HTML tag shown as text; markdown and code stay as written. */
export function postAsData(md: string): string {
  let out = md.replace(/\r\n?/g, '\n');
  for (let round = 0; round < 3; round++) {
    const found = htmlTokens(out);
    if (found !== null && found.length === 0) return out;
    out = found === null ? escapeAll(out) : run(out, AS_DATA);
  }
  const left = htmlTokens(out);
  return left !== null && left.length === 0 ? out : escapeAll(out);
}

// ─── Mention chips ──────────────────────────────────────────────────────────

const CHIP_OPEN = '<span class="th-mention">';
const CHIP_CLOSE = '</span>';
/** Display words as character references: inside the chip they are text, never markup. */
const asText = (s: string) => s.replace(/[&<>"'`*_~[\]()!#=|\\{}:]/g, (c) => `&#${c.charCodeAt(0)};`);
const MENTION_RE = /(^|\s)@([^\s]+)/g;
const isText = (t: Node) => t.type === 'text' && !t.tokens;

/** The `@words` a message names outside code, each with its trailing punctuation cut. */
export function mentionWords(md: string): string[] {
  let toks: Token[];
  try { toks = lex(md.replace(/\r\n?/g, '\n')); } catch { return []; }
  const out: string[] = [];
  for (const t of toks) {
    for (const n of collect(t as Node, isText, [])) {
      for (const m of n.raw.matchAll(MENTION_RE)) {
        const word = m[2].replace(/[.,;:!?)]+$/, '');
        if (word) out.push(word);
      }
    }
  }
  return out;
}

/** A Super's token without its row (the feed has no targets list): `@SuperAgent-Harbor`. */
const SUPER_TOKEN = /^SuperAgent-(.+)$/i;

/**
 * Each known `@<token>` in a SAFE body (the output of {@link postAsData}) drawn as its chip
 * (drawing 3: "@Super Agent · Harbor"), display only. Only text tokens are touched (code stays as
 * written), an unknown token stays text, and the result is checked: the chip must be the only
 * HTML marked finds, or the body is returned without chips.
 */
export function withMentionChips(safe: string, rows: readonly MentionRow[]): string {
  if (!safe.includes('@')) return safe;
  const byToken = new Map(rows.map((r) => [r.token.toLowerCase(), r]));
  const display = (tok: string): string | null => {
    const row = byToken.get(tok.toLowerCase());
    if (row) return row.display;
    const sup = SUPER_TOKEN.exec(tok);
    return sup ? `Super Agent · ${sup[1]}` : null;
  };
  const out = run(safe, {
    wanted: (t) => isText(t) && t.raw.includes('@'),
    leaf: (t) => t.raw.replace(MENTION_RE, (whole, lead: string, raw: string) => {
      const tail = /[.,;:!?)]+$/.exec(raw)?.[0] ?? '';
      const words = display(tail ? raw.slice(0, raw.length - tail.length) : raw);
      return words === null ? whole : `${lead}${CHIP_OPEN}@${asText(words)}${CHIP_CLOSE}${tail}`;
    }),
    fallback: (raw) => raw,
  });
  if (out === safe) return safe;
  const found = htmlTokens(out);
  return found !== null && found.every((h) => h === CHIP_OPEN || h === CHIP_CLOSE) ? out : safe;
}

// ─── What he attached ───────────────────────────────────────────────────────

/**
 * A message's attached things out of its words: the box writes each as a line of its own
 * (`[Picture 1: <path>]`, read by the chat's own parser), which the agent reads and the row draws
 * as the picture. `paths`: pictures and videos; `voices`: voice notes' take refs. A line inside
 * code stays as written.
 */
export function attachedIn(md: string): { text: string; paths: string[]; voices: string[] } {
  const paths: string[] = [];
  const voices: string[] = [];
  if (!/^\[(?:Picture|Video|Voice) \d+: /m.test(md)) return { text: md, paths, voices };
  let toks: Token[];
  try { toks = lex(md.replace(/\r\n?/g, '\n')); } catch { return { text: md, paths, voices }; }
  const text = toks.map((t) => {
    const split = t.type === 'code' ? null : splitPictureParts(t.raw);
    if (!split) return t.raw;
    for (const p of split.parts) (p.kind === 'voice' ? voices : paths).push(p.path);
    const words = [split.preamble, ...split.parts.map((p) => p.words)].filter(Boolean).join('\n');
    return words + (/\n+$/.exec(t.raw)?.[0] ?? '');
  }).join('');
  return { text: text.trim(), paths, voices };
}

/** One run of a body's markdown as MarkdownPreview draws it: data, then the chips. */
export function threadsBody(md: string, rows: readonly MentionRow[] = []): string {
  return withMentionChips(postAsData(md), rows);
}

// ─── The chat's blocks ──────────────────────────────────────────────────────

export type ThreadPart =
  | { kind: 'md'; text: string }
  | { kind: 'drawing'; html: string };

/** Drawn by its own script or shadow root alone: nothing would show, since neither works here (`HtmlView`'s `locked`). */
const onlyScripted = (html: string) => /<(?:script|template)/i.test(html) && !/<(?:svg|img)\b/i.test(html) && drawingLines(html).length === 0;

const LINK_DEFS = /^ {0,3}\[[^\]\n]+\]:\s.*$/gm;

/**
 * THE one way a Threads body becomes what is on the page, in written order: runs of markdown
 * ({@link threadsBody}) and drawings (`ThreadDrawing`). Every other chat block, an unfinished
 * drawing and one past the chat's own limits are told in words (`src/lib/threads/post-blocks.ts`),
 * so no block is ever an empty place. What `THREAD_BLOCKS` (src/lib/automations/runner.ts) promises
 * an agent is exactly this.
 */
export function threadsParts(md: string, rows: readonly MentionRow[] = []): ThreadPart[] {
  const pieces = postPieces(md);
  if (!pieces.some((p) => p.kind === 'block')) return md.trim() ? [{ kind: 'md', text: threadsBody(md, rows) }] : [];
  const out: ThreadPart[] = [];
  let drawn = 0;
  const say = (text: string) => {
    const words = text.replace(/^\n+/, '').trimEnd();
    const last = out.at(-1);
    if (!words) return;
    if (last?.kind === 'md') last.text += `\n\n${words}`; else out.push({ kind: 'md', text: words });
  };
  for (const p of pieces) {
    if (p.kind === 'text') { say(p.text); continue; }
    const draws = p.name === 'html' && p.closed && !!p.code.trim() && drawn < MAX_HTMLS_PER_MESSAGE && !onlyScripted(p.code)
      && new TextEncoder().encode(p.code).length <= MAX_HTML_BYTES;
    if (!draws) { say(blockWords(p, 'md')); continue; }
    drawn++;
    out.push({ kind: 'drawing', html: p.code });
  }
  // A link's definition reaches every run of the body, whichever side of a drawing it was written on.
  const defs = out.flatMap((p) => (p.kind === 'md' ? p.text.match(LINK_DEFS) ?? [] : [])).join('\n');
  return out.map((p) => (p.kind === 'md' ? { kind: 'md', text: threadsBody(defs ? `${p.text}\n\n${defs}` : p.text, rows) } : p));
}
