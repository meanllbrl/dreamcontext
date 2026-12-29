/**
 * The chat's blocks inside a Threads post, found once and told in words once.
 *
 * An agent may write the chat's fences (`dream-html`, `dream-view`, `dream-actions`, `dream-voice`)
 * anywhere. The Threads page draws a drawing and tells every other block in words; a banner, a
 * list's one-line preview, a widget and the clipboard have words only. All of them read a post
 * through this file, so no block is ever an empty place, raw HTML or raw JSON on one of them while
 * another shows it (the reason it exists: owner 26 Dec, a drawing answered him with nothing).
 *
 * A post is DATA and may come from a teammate's synced file: nothing here is a control, a secret's
 * card is its title and key names only, and every scan is linear.
 *
 * Pure: no node imports, the dashboard bundles it too.
 */

export type PostBlockName = 'html' | 'view' | 'actions' | 'voice';

export interface PostBlock {
  kind: 'block';
  name: PostBlockName;
  /** What follows the name on the fence line (`dream-voice <title>`). */
  title: string;
  code: string;
  /** Its closing fence was written. */
  closed: boolean;
}

export type PostPiece = { kind: 'text'; text: string } | PostBlock;

/** A fence line, after any list or quote marks in front of it. */
const FENCE = /^((?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t]))*)([ \t]*)(`{3,}|~{3,})[ \t]*(.*)$/;
const DREAM = /^dream-(html|view|actions|voice)(?:[ \t]+(.*))?$/i;

/** `line` without the first `n` quote marks. */
function unquote(line: string, n: number): string {
  let at = 0;
  for (let i = 0; i < n; i++) {
    let k = at;
    while (line[k] === ' ' || line[k] === '\t') k++;
    // The first one missing ends it: a line costs its own length, however many marks the fence had.
    if (line[k] !== '>') break;
    at = line[k + 1] === ' ' || line[k + 1] === '\t' ? k + 2 : k + 1;
  }
  return line.slice(at);
}

/**
 * The post cut at its blocks, in written order. A fence is read line by line: one that sits inside
 * another code block (a post that EXPLAINS a block) stays code; one inside a list item or a quote is
 * a block like any other. A block with no closing fence runs to the end (`closed: false`).
 */
export function postPieces(md: string): PostPiece[] {
  const src = md.replace(/\r\n?/g, '\n');
  if (!/dream-(?:html|view|actions|voice)/i.test(src)) return src ? [{ kind: 'text', text: src }] : [];
  const lines = src.split('\n');
  const out: PostPiece[] = [];
  let text: string[] = [];
  /** The indent a block just lifted from a list item leaves on the lines after it. */
  let dedent = 0;
  const flush = () => { if (text.some((l) => l.trim())) out.push({ kind: 'text', text: text.join('\n') }); text = []; };
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (dedent > 0) {
      const lead = /^ */.exec(line)![0].length;
      if (line.trim() && lead < dedent) dedent = 0; else line = line.slice(Math.min(lead, dedent));
    }
    const m = line.includes('```') || line.includes('~~~') ? FENCE.exec(line) : null;
    if (!m || (m[3][0] === '`' && m[4].includes('`'))) { text.push(line); continue; }
    const [, marks, indent, fence, info] = m;
    const quotes = (marks.match(/>/g) ?? []).length;
    const dream = DREAM.exec(info.trim());
    const body: string[] = [];
    let j = i + 1;
    let closed = false;
    for (; j < lines.length; j++) {
      const at = unquote(lines[j], quotes).trim();
      if (at.length >= fence.length && at === fence[0].repeat(at.length)) { closed = true; break; }
      body.push(lines[j]);
    }
    if (!dream) {
      // Line by line: a long block spread into one call overflows the stack, and with it the whole feed.
      for (let k = i; k < Math.min(closed ? j + 1 : j, lines.length); k++) text.push(k === i ? line : lines[k]);
      i = j;
      continue;
    }
    // A list mark with nothing but the block after it leaves no empty bullet behind.
    flush();
    const pad = marks.replace(/>/g, '').length + indent.length;
    out.push({
      kind: 'block', name: dream[1].toLowerCase() as PostBlockName, title: (dream[2] ?? '').trim(), closed,
      code: body.map((l) => unquote(l, quotes)).join('\n'),
    });
    if (pad > 0 && !quotes) dedent = pad;
    i = j;
  }
  flush();
  return out;
}

// ─── A drawing's words ──────────────────────────────────────────────────────

/** What stands for a drawing with no words in it. */
export const DRAWING_LINE = 'A drawing is in this post.';
/** What stands for a card nobody can read. */
export const BROKEN_CARD_LINE = 'A card in this post could not be read.';
/** The longest a drawing is told in words. */
export const DRAWING_WORDS_MAX = 2000;
/** A drawing read for its words, at most. */
const HTML_READ_MAX = 256 * 1024;

const SKIPPED = new Set(['script', 'style', 'template', 'noscript', 'title', 'iframe', 'object']);
/** Marks inside a word or a sentence: no room is made around them. */
const INLINE = new Set(['a', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'mark', 'small', 'sub', 'sup', 'kbd', 'abbr', 'time', 'wbr', 'font', 'tspan']);
/** Beside its neighbour, on the same line. */
const BESIDE = new Set(['span', 'td', 'th', 'label', 'button', 'input', 'img', 'svg', 'path', 'rect', 'circle', 'line', 'g']);

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·',
  bull: '•', times: '×', rarr: '→', larr: '←', uarr: '↑', darr: '↓', check: '✓', copy: '©', reg: '®', trade: '™',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»', euro: '€', pound: '£', deg: '°',
};
const decode = (s: string): string => s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{2,8});/gi, (whole, e: string) => {
  if (e[0] !== '#') return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? whole;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 31 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' ';
});

/** Where the tag opened at `i` ends (past its `>`, quotes read), or -1. */
function tagEnd(s: string, i: number): number {
  let quote = '';
  for (let k = i + 1; k < s.length; k++) {
    const c = s[k];
    if (quote) { if (c === quote) quote = ''; } else if (c === '>') return k + 1;
    else if ((c === '"' || c === "'") && s[k - 1] === '=') quote = c;
  }
  return -1;
}

/** The lines a drawing shows, in reading order: no tags, scripts, styles or empty lines. */
export function drawingLines(html: string): string[] {
  const s = html.slice(0, HTML_READ_MAX);
  // ASCII only: `İ` in lower case is two characters, and every place after it would shift.
  const lower = s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  let out = '';
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { out += s.slice(i).replace(/\s+/g, ' '); break; }
    out += s.slice(i, lt).replace(/\s+/g, ' ');
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-z][a-z0-9-]*)|^<[!?]/i.exec(s.slice(lt, lt + 40));
    if (!tag) { out += '<'; i = lt + 1; continue; }
    const end = tagEnd(s, lt);
    if (end < 0) break;
    const name = (tag[2] ?? '').toLowerCase();
    i = end;
    if (SKIPPED.has(name) && !tag[1]) {
      const close = lower.indexOf(`</${name}`, end);
      if (close < 0) break;
      const past = tagEnd(s, close);
      if (past < 0) break;
      i = past;
      continue;
    }
    if (name === 'img') out += ` ${/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(s.slice(lt, Math.min(end, lt + 2000)))?.slice(1).find(Boolean) ?? ''} `;
    else if (!INLINE.has(name)) out += BESIDE.has(name) ? ' ' : '\n';
  }
  return decode(out).split('\n')
    .map((l) => l.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').replace(/ ([.,;:!?)])/g, '$1').trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l));
}

// ─── Every other block's words ──────────────────────────────────────────────

const clip = shortWords;
/** A value of a card as one line of text; anything but a string is nothing. */
const str = (v: unknown, max = 400): string => (typeof v === 'string' ? clip(v.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim(), max) : '');
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, max) : [])
  .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x));

/** How words are written: as markdown (the page), or bare (a banner, a one-line preview). */
interface Ink { text(s: string): string; code(s: string): string; bold(s: string): string; item(s: string): string; box(s: string): string; command(s: string): string; link(label: string, url: string): string }

const MD: Ink = {
  text: (s) => s.replace(/[\\`*_[\]#<>|~=]/g, '\\$&'),
  code: (s) => (s ? `\`${s.replace(/`/g, "'")}\`` : ''),
  bold: (s) => (s ? `**${MD.text(s)}**` : ''),
  item: (s) => `- ${s}`,
  box: (s) => `- [ ] ${s}`,
  command: (s) => {
    let n = 3;
    for (const m of s.matchAll(/`{3,}/g)) n = Math.max(n, m[0].length + 1);
    return `${'`'.repeat(n)}sh\n${s}\n${'`'.repeat(n)}`;
  },
  link: (label, url) => `[${MD.text(label)}](${url})`,
};
const BARE: Ink = { text: (s) => s, code: (s) => s, bold: (s) => s, item: (s) => s, box: (s) => s, command: (s) => s, link: (label) => label };

/** An https address a reader may press, else ''. */
function webLink(raw: unknown): { href: string; host: string } | null {
  try {
    const u = new URL(typeof raw === 'string' ? raw.trim() : '');
    return u.protocol === 'https:' && !u.username && !u.password ? { href: u.href.replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16)}`), host: u.host } : null;
  } catch { return null; }
}

/** A row of buttons: each one's label and where it would have led. */
function buttonWords(code: string, ink: Ink): string {
  let raw: unknown;
  try { raw = JSON.parse(code); } catch { return BROKEN_CARD_LINE; }
  const rows = list(Array.isArray(raw) ? raw : [raw], 12).map((b) => {
    const label = str(b.label, 80) || 'Button';
    const action = str(b.action, 20).toLowerCase();
    if (action === 'url') {
      const link = webLink(b.url);
      return ink.item(link ? `${ink.link(label, link.href)} (${ink.text(link.host)})` : ink.text(label));
    }
    const said = action === 'ask' ? str(b.text) : '';
    const target = str(b.path) || str(b.id, 200) || str(b.repo, 200);
    const kind = action === 'develop' ? 'task' : /^(task|knowledge|studio)$/.test(action) ? action : '';
    return ink.item(ink.text(label) + (said ? `: “${ink.text(said)}”` : target ? `: ${kind ? `${kind} ` : ''}${ink.code(target)}` : ''));
  });
  return rows.length ? rows.join('\n') : BROKEN_CARD_LINE;
}

/** The card types with nothing to tell in a post: they only steer the chat they were written for. */
const SILENT = new Set(['title', 'checkout', 'voice']);

function cardWords(code: string, ink: Ink): string {
  let card: Record<string, unknown>;
  try { card = JSON.parse(code) as Record<string, unknown>; } catch { return BROKEN_CARD_LINE; }
  if (!card || typeof card !== 'object' || Array.isArray(card)) return BROKEN_CARD_LINE;
  const type = str(card.type, 40);
  if (SILENT.has(type)) return '';
  const { text, code: mono, bold } = ink;
  const para = (...parts: string[]) => parts.filter(Boolean).join('\n\n');
  const names = (id: string, before: string, after = '') => (id ? `${before} ${mono(id)}${after}.` : BROKEN_CARD_LINE);
  switch (type) {
    case 'run': {
      const command = typeof card.command === 'string' ? card.command.replace(/\u0000/g, '').trim() : '';
      const cwd = str(card.cwd, 200);
      return command ? para(text(str(card.why)), cwd ? `In ${mono(cwd)}:` : '', ink.command(command)) : BROKEN_CARD_LINE;
    }
    // Names only: a hint or an extra field could hold the value itself, so neither is repeated.
    case 'secret': {
      const keys = list(card.fields, 8).map((f) => str(f.key, 64)).filter((k) => /^[A-Za-z_]\w*$/.test(k));
      const title = str(card.title, 120);
      return title || keys.length
        ? `Asks for a secret: ${bold(title) || 'no name'}${keys.length ? ` (${keys.map(mono).join(', ')})` : ''}. It is filled in from a chat, never here.`
        : BROKEN_CARD_LINE;
    }
    case 'checklist': {
      const items = list(card.items, 40).map((i) => { const hint = str(i.hint); const t = str(i.text); return t ? ink.box(text(t) + (hint ? ` (${text(hint)})` : '')) : ''; }).filter(Boolean);
      return para(bold(str(card.title, 120)), text(str(card.intro, 2000)), items.join('\n')) || BROKEN_CARD_LINE;
    }
    case 'pin': {
      if (card.drop === true) return '';
      const facts = list(card.facts, 6).map((f) => { const label = str(f.label); const url = str(f.url, 200); return text(label) + (label && url && !url.includes(label) ? ` ${mono(url)}` : url && label ? ` (${mono(url)})` : ''); }).filter(Boolean);
      return para(facts.join(' · '), text(str(card.lede)), text(str(card.detail, 4000))) || BROKEN_CARD_LINE;
    }
    case 'mcp': {
      const servers = (Array.isArray(card.servers) ? card.servers.slice(0, 8) : []).map((x) => str(x, 200)).filter(Boolean);
      return servers.length ? para(`Needs these connections: ${servers.map(mono).join(', ')}.`, text(str(card.why))) : BROKEN_CARD_LINE;
    }
    case 'insight': return names(str(card.id, 80), 'The insight');
    case 'agent-thread': return names(str(card.slug, 80), 'The thread of');
    case 'automation': return names(str(card.slug, 80), 'The routine', ' waits for your approval');
    case 'app-request': return names(str(card.id, 80), 'The app request', ' waits for your answer');
    case 'learned': return names(str(card.id, 80), 'The rule', ' was saved');
    default: return type ? `A card Threads does not show (${mono(type)}) is in this post.` : BROKEN_CARD_LINE;
  }
}

/** What a block says, as markdown (`md`) or bare text. '' only when it has nothing to tell. */
export function blockWords(b: PostBlock, form: 'md' | 'bare'): string {
  const ink = form === 'md' ? MD : BARE;
  if (b.name === 'actions') return buttonWords(b.code, ink);
  if (b.name === 'view') return cardWords(b.code, ink);
  if (b.name === 'voice') return [ink.bold(b.title), b.code.trim()].filter(Boolean).join('\n\n');
  const lines = drawingLines(b.code);
  if (!lines.length) return DRAWING_LINE;
  return form === 'bare'
    ? `Drawing: ${clip(lines.join(' '), DRAWING_WORDS_MAX)}`
    : `Drawing, in words:\n\n${clip(lines.join('\n'), DRAWING_WORDS_MAX).split('\n').map(MD.text).join('\n')}`;
}

/** The post as markdown with every block told in words: what goes on the clipboard. */
export const postInWords = (md: string): string => wordsOf(md, 'md');
/** The same for a place that sends the text as it is (Telegram, Slack): a block's words with no markdown
 *  of their own, what was written around the blocks untouched. */
export const postInBareWords = (md: string): string => wordsOf(md, 'bare');

function wordsOf(md: string, form: 'md' | 'bare'): string {
  const pieces = postPieces(md);
  if (!pieces.some((p) => p.kind === 'block')) return md;
  return pieces.map((p) => (p.kind === 'text' ? p.text.trim() : blockWords(p, form))).filter(Boolean).join('\n\n');
}

// ─── The short forms ────────────────────────────────────────────────────────
//
// A thread keeps what was said whole. A place with little room makes its short form HERE, from the
// whole text: never half a word, never the inside of a block.

/** `s` in at most `max` characters, "…" included, ending at a whole word. */
export function shortWords(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 1) return max === 1 ? '…' : '';
  let at = max - 1;
  if (!/\s/.test(s[at])) {
    let space = at - 1;
    while (space > 0 && !/\s/.test(s[space])) space--;
    // One word longer than half the room is cut inside: an address, never a sentence's word.
    if (space > max / 2) at = space;
  }
  // Never between the two halves of one character (an emoji).
  if (/[\ud800-\udbff]/.test(s[at - 1])) at--;
  return `${s.slice(0, at).trimEnd()}…`;
}

/** Does this text stop inside a code fence that was never closed? Where that fence starts, or -1. */
function openFence(md: string): number {
  let at = 0;
  let open: { mark: string; at: number } | null = null;
  for (const line of md.split('\n')) {
    const m = /^(?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t]))*[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (m && !open && !(m[1][0] === '`' && m[2].includes('`'))) open = { mark: m[1], at };
    else if (m && open && m[1][0] === open.mark[0] && m[1].length >= open.mark.length && !m[2].trim()) open = null;
    at += line.length + 1;
  }
  return open ? open.at : -1;
}
export const endsInsideBlock = (md: string): boolean => openFence(md.replace(/\r\n?/g, '\n')) >= 0;

/** The post as markdown in at most `max` characters: its chat blocks told in words, then cut at a whole
 *  word, before a code block that does not fit (one that opens the post is closed again). */
export function shortMarkdown(md: string, max: number): string {
  const words = postInWords(md).replace(/\r\n?/g, '\n').trim();
  if (words.length <= max) return words;
  const cut = shortWords(words, max);
  const fence = openFence(cut);
  if (fence < 0) return cut;
  const before = cut.slice(0, fence).trimEnd();
  if (before) return `${before}…`;
  const mark = /`{3,}|~{3,}/.exec(cut)![0];
  return `${shortWords(words, max - mark.length - 1)}\n${mark}`;
}

/** What an old record that was cut is shown with, after its text. */
export const CUT_LINE = 'The rest of this message was not kept.';

/** An entry's text for a place that takes only text (a prompt, a terminal, a history row): as it was
 *  saved, or, of a record that was cut, its words to the last whole one, its open block closed, and
 *  {@link CUT_LINE}. A view that draws the entry shows the line itself, from `cut`. */
export function toldText(e: { text: string; cut?: boolean }): string {
  if (!e.cut) return e.text;
  const words = postInWords(withoutCutTail(e.text)).replace(/\r\n?/g, '\n');
  const fence = openFence(words);
  const mark = fence < 0 ? '' : `\n${/`{3,}|~{3,}/.exec(words.slice(fence))![0]}`;
  return `${words}${mark}\n\n(${CUT_LINE})`;
}

/** The text of a record that was cut when it was saved, without the half word (or half tag) it ends in. */
export function withoutCutTail(md: string): string {
  const inside = endsInsideBlock(md);
  let at = md.length;
  while (at > 0 && !/\s/.test(md[at - 1]) && !(inside && md[at - 1] === '>')) at--;
  // One unbroken run of characters: there is no half word to tell.
  if (at === 0) return md;
  return inside ? md.slice(0, at) : `${md.slice(0, at).trimEnd()}…`;
}

/**
 * The post as bare words: `plain` strips the markdown of what was written around the blocks, and
 * never sees a block's own words (a command would lose its marks). Buttons are left out unless they
 * are all there is: a one-line preview has room for what was said.
 */
export function plainWithBlocks(md: string, plain: (text: string) => string): string {
  const pieces = postPieces(md);
  if (!pieces.some((p) => p.kind === 'block')) return plain(md);
  const say = (buttons: boolean) => pieces
    .map((p) => (p.kind === 'text' ? plain(p.text) : p.name === 'actions' && !buttons ? '' : blockWords(p, 'bare')))
    .map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ');
  return say(false) || say(true);
}
