/**
 * Text going into Slack (slack-izin-profili S3, slack-bicim): agents write Markdown or Slack's own marks (`*x*` is bold, as in Slack), and
 * this is the ONE place it becomes Slack's own `mrkdwn` (the Telegram twin is
 * `../telegram/format.ts`). Escaped first, so nothing can become a mention (`<!channel>`, `<@U…>`)
 * or a link the writer did not mean (an agent's own words may mention: `SlackMentions`); then the Markdown marks are turned into Slack's: bold,
 * italic, strike, inline code, code blocks, headings, lists, quotes, links, rules and tables.
 * Secrets and this Mac's paths are removed; long text splits at SLACK_TEXT_MAX without breaking a
 * code block.
 */
import { homedir } from 'node:os';
import { redactSecrets } from '../telegram/format.js';
import { SLACK_TEXT_MAX } from './contract.js';

/** Slack's three control characters (`&`, `<`, `>`): after this nothing in the text is markup. */
export function escapeSlack(text: string): string {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * How the agent's own words may reach people (owner 2026-12-21: the Super's seven `<@U…>` tagged
 * nobody). Off (the default) = every `<` is escaped, nothing pings: system lines and anything
 * quoted. On = Slack's own mention forms an agent wrote (`<@U…>`, `<!here>`, `<!channel>`,
 * `<#C…>`) go as written, and `@Name` of a channel member (`names`, lower-cased name → user id,
 * ambiguous names already dropped) becomes `<@U…>`. A quote line (`> …`) never pings.
 */
export interface SlackMentions {
  mentions?: boolean;
  /** `<!here>` and `<!channel>` too: only a room `say`, never a routine's result (Super 2026-12-21). */
  broadcast?: boolean;
  names?: ReadonlyMap<string, string>;
}

/** Slack's own mention forms, as they read once escaped (an optional `|label` kept). */
const MENTION_RE = /&lt;((?:@[UW][A-Z0-9]{2,30}|#[CG][A-Z0-9]{2,30})(?:\|[^\s&|]{1,80})?)&gt;/g;
/** A channel-wide ping, once escaped. */
const BROADCAST_RE = /&lt;(!(?:here|channel))&gt;/g;
/** `@` then up to three words of a name (a handle may hold `.`, `-`, `'`). */
const AT_NAME_RE = /(^|[^\p{L}\p{N}_@.&/:=])@([\p{L}\p{N}][\p{L}\p{N}._'’-]*(?:[^\S\n]+[\p{L}\p{N}][\p{L}\p{N}._'’-]*){0,2})/gu;

/** A name as the lookup keys it: one form for `İlker`/`ilker`/`Ilker`/`ılker`, whatever the case (dotted and dotless i are one letter). */
export function slackNameKey(name: string): string {
  return String(name ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i');
}

/** A home folder path in the text becomes `~` (the Mac's user name never leaves). */
function scrubHome(text: string, home: string): string {
  if (!home || home === '/' || home.length < 3) return text;
  return text.split(home).join('~');
}

// Private-use marks that never survive into the output (any already in the text are dropped).
const CODE = '';
const BOLD = '';
const ITAL = '';
const STRK = '';
const MARKS_RE = /[-]/g;
const ZWSP = '​';
/** The longest span still drawn italic: past it the writer meant a sentence, not a stress. */
const ITALIC_MAX = 60;

/**
 * Slack draws `*x*` / `_x_` / `~x~` only when the mark does not touch a letter on its outside
 * (`*DAU*lar` stays raw). A zero-width space keeps the boundary without changing what is read.
 */
function closeMark(text: string, mark: string, out: string): string {
  const re = new RegExp(`([\\p{L}\\p{N}])?${mark}([^${mark}]+)${mark}([\\p{L}\\p{N}])?`, 'gu');
  return text.replace(re, (_m, a: string | undefined, body: string, b: string | undefined) =>
    `${a ? a + ZWSP : ''}${out}${body}${out}${b ? ZWSP + b : ''}`);
}

/** One line's inline Markdown as Slack mrkdwn (already free of block marks). */
function inline(raw: string, m: SlackMentions = {}): string {
  const codes: string[] = [];
  // Inline code first: its inside is only escaped, never read as marks.
  let s = raw.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t: string, body: string) => {
    codes.push(`\`${escapeSlack(body.trim() || body)}\``);
    return `${CODE}${codes.length - 1}${CODE}`;
  });
  s = escapeSlack(s);
  // Markdown autolink `<https://…>` (escaped above) is a link again.
  s = s.replace(/&lt;(https?:\/\/[^\s<>|]{1,500}?)&gt;/g, (_m, url: string) => { codes.push(`<${url}>`); return `${CODE}${codes.length - 1}${CODE}`; });
  if (m.mentions) {
    // The agent's own mention, set aside like code so no mark rule eats a `_` in its label.
    s = s.replace(MENTION_RE, (_m, body: string) => { codes.push(`<${body}>`); return `${CODE}${codes.length - 1}${CODE}`; });
    if (m.broadcast) s = s.replace(BROADCAST_RE, (_m, body: string) => { codes.push(`<${body}>`); return `${CODE}${codes.length - 1}${CODE}`; });
    const names = m.names;
    if (names?.size) {
      // `@Name`: the longest run of words that is a member's name; an unknown name stays as written.
      s = s.replace(AT_NAME_RE, (whole, pre: string, words: string, at: number, all: string) => {
        // Inside an address (`https://medium.com/@x`, `[a](https://…?u=@x)`) it is part of the link.
        const token = all.slice(all.slice(0, at).search(/\S*$/), at + pre.length);
        if (/https?:|www\.|\]\(/i.test(token)) return whole;
        // A name ends at a full stop: `@Mehmet. Yarın gel` is Mehmet, then a new sentence.
        // Words split on any space in a line (two spaces, a tab, a no-break space), their spacing kept.
        const spans = [...words.matchAll(/\S+/g)].map((x) => ({ w: x[0], end: x.index + x[0].length }));
        const stop = spans.findIndex((x) => x.w.endsWith('.'));
        const kept = stop >= 0 ? spans.slice(0, stop + 1) : spans;
        const parts = kept.map((x) => x.w);
        // A word past the ones read (a fourth: `@Ayşe Nur Yılmaz Demir`) still counts as a surname.
        const next = stop < 0 ? /^[^\S\n]+([\p{L}\p{N}])/u.exec(all.slice(at + whole.length)) : null;
        if (next) parts.push(next[1]);
        // A capitalised next word, or one in a lower-case name's own case, is a surname (`@Mehmet Yılmaz`,
        // `@mehmet yılmaz`, `@mehmet Yılmaz`): unless the whole is a member's full name, it tags no one.
        const lower = !/^\p{Lu}/u.test(parts[0]);
        for (let n = kept.length; n > 0; n--) {
          if (n < parts.length && (/^\p{Lu}/u.test(parts[n]) || lower)) return whole;
          const head = words.slice(0, kept[n - 1].end);
          // A Turkish suffix after an apostrophe (`@Mehmet'e`, `@Mehmet’in`) stays after the mention.
          const cut = Math.max(head.lastIndexOf("'"), head.lastIndexOf('’'));
          for (const name of [head.replace(/[.'’-]+$/, ''), ...(cut > head.search(/\S*$/) ? [head.slice(0, cut)] : [])]) {
            const id = names.get(slackNameKey(name));
            if (!id) continue;
            codes.push(`<@${id}>`);
            return `${pre}${CODE}${codes.length - 1}${CODE}${words.slice(name.length)}`;
          }
        }
        return whole;
      });
    }
  }
  // A link's address is set aside like code, so no mark rule below can eat a `_` or `*` inside it.
  const link = (label: string, url: string) => {
    codes.push(`<${url}|`);
    return `${CODE}${codes.length - 1}${CODE}${label.replace(/\|/g, '/')}>`;
  };
  // A picture on the web reads as its link; a local one stays as written.
  s = s.replace(/!\[([^\]\n]{0,200})\]\((https?:\/\/[^\s()<>|]{1,500})\)/g, (_m, alt: string, url: string) => link(alt || url, url));
  s = s.replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()<>|]{1,500})\)/g, (_m, label: string, url: string) => link(label, url));
  // Bold (`**x**`, `__x__`) before italic, so its stars are not read as two italics.
  s = s.replace(/\*\*\*(?=\S)([^*\n]*?\S)\*\*\*/g, `${BOLD}${ITAL}$1${ITAL}${BOLD}`);
  s = s.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, `${BOLD}$1${BOLD}`);
  s = s.replace(/(^|[^\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, `$1${BOLD}$2${BOLD}`);
  // A single star is Slack's own bold, and the way agents write emphasis for Slack: read it as bold
  // (as Markdown italic it turned whole paragraphs and every list label italic).
  s = s.replace(/(^|[^\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/gu, `$1${BOLD}$2${BOLD}`);
  // Italic is `_x_`, for a short phrase only: a long span wrapped in it is a whole sentence drawn
  // slanted, so its marks are dropped.
  s = s.replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}_])/gu, (_m, a: string, body: string) =>
    body.length > ITALIC_MAX ? `${a}${body}` : `${a}${ITAL}${body}${ITAL}`);
  s = s.replace(/~~(?=\S)([^~\n]*?\S)~~/g, `${STRK}$1${STRK}`);
  s = closeMark(s, BOLD, '*');
  s = closeMark(s, ITAL, '_');
  s = closeMark(s, STRK, '~');
  s = s.replace(new RegExp(`${CODE}(\\d+)${CODE}`, 'g'), (_m, i: string) => codes[Number(i)] ?? '');
  return s.replace(MARKS_RE, '');
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([^`\s]*)\s*$/;
const HEADING_RE = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const RULE_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const BULLET_RE = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const TABLE_RE = /^\s*\|.*\|\s*$/;
const TABLE_RULE_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const BULLETS = ['•', '◦', '▪'];

/** A list, quote or plain line (never inside a code block). */
function block(line: string, m: SlackMentions = {}): string {
  const h = HEADING_RE.exec(line);
  if (h) return h[1] ? inline(`**${h[1].replace(/\*\*/g, '')}**`, m) : '';
  if (RULE_RE.test(line)) return '──────────';
  const q = QUOTE_RE.exec(line);
  // A quote is someone else's words: it never pings.
  if (q) return `> ${block(q[1])}`.trimEnd();
  const b = BULLET_RE.exec(line);
  if (b) {
    const level = Math.floor(b[1].replace(/\t/g, '  ').length / 2);
    const task = /^\[([ xX])\]\s+(.*)$/.exec(b[2]);
    const body = task ? `${task[1] === ' ' ? '☐' : '☑'} ${inline(task[2], m)}` : inline(b[2], m);
    return `${'    '.repeat(level)}${BULLETS[Math.min(level, BULLETS.length - 1)]} ${body}`;
  }
  const o = ORDERED_RE.exec(line);
  if (o) return `${'    '.repeat(Math.floor(o[1].replace(/\t/g, '  ').length / 2))}${o[2]}. ${inline(o[3], m)}`;
  return inline(line, m);
}

/**
 * Markdown as Slack shows it (mrkdwn). Code blocks keep their text and spacing (the language tag
 * is dropped: Slack has none); a table becomes a code block so its columns stay lined up.
 */
export function markdownToSlack(md: string, m: SlackMentions = {}): string {
  const lines = String(md ?? '').replace(MARKS_RE, '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = FENCE_RE.exec(line);
    if (fence !== null) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2]) { out.push('```'); fence = null; }
      else out.push(escapeSlack(line));
      continue;
    }
    if (f) { fence = f[1]; out.push('```'); continue; }
    if (TABLE_RE.test(line) && i + 1 < lines.length && TABLE_RULE_RE.test(lines[i + 1])) {
      out.push('```');
      while (i < lines.length && TABLE_RE.test(lines[i])) {
        if (!TABLE_RULE_RE.test(lines[i])) out.push(escapeSlack(lines[i].trim()));
        i++;
      }
      i--;
      out.push('```');
      continue;
    }
    const shown = block(line, m).trimEnd();
    // Blank lines fold to one, outside code blocks only.
    if (shown || out[out.length - 1] !== '') out.push(shown);
  }
  if (fence !== null) out.push('```');
  return out.join('\n').replace(/^\n+|\s+$/g, '');
}

/** An answer as Slack shows it: secrets and the home folder removed, then the Markdown converted. */
export function slackText(text: string, o: { home?: string } & SlackMentions = {}): string {
  return markdownToSlack(scrubHome(redactSecrets(String(text ?? '')), o.home ?? homedir()), { mentions: o.mentions, broadcast: o.broadcast, names: o.names });
}

/** The text ends inside an open code block (an odd number of fence lines). */
function insideFence(text: string): boolean {
  return ((text.match(/^```/gm) ?? []).length % 2) === 1;
}

/**
 * One Slack message per piece, at most `max` characters: broken at a blank line, else a line, else
 * a space. A cut inside a code block closes it and opens it again at the top of the next piece,
 * so both halves still show as code. Never cut inside an escape (`&amp;`) or a link (`<…>`).
 */
export function splitSlack(text: string, max = SLACK_TEXT_MAX): string[] {
  const out: string[] = [];
  let rest = String(text ?? '');
  while (rest.length > max) {
    // A cut inside a code block adds "\n```": leave room for it.
    const room = insideFence(rest.slice(0, max)) ? max - 4 : max;
    let cut = rest.lastIndexOf('\n\n', room);
    if (cut < room / 2) cut = rest.lastIndexOf('\n', room);
    if (cut < room / 2) cut = rest.lastIndexOf(' ', room);
    if (cut < room / 2) cut = room;
    const amp = rest.lastIndexOf('&', cut);
    if (amp > cut - 6 && rest.indexOf(';', amp) >= cut) cut = amp;
    const lt = rest.lastIndexOf('<', cut);
    if (lt > rest.lastIndexOf('>', cut - 1) && lt > 0) cut = lt;
    let piece = rest.slice(0, cut).trimEnd();
    let next = rest.slice(cut);
    if (insideFence(piece)) {
      piece += '\n```';
      next = `\`\`\`\n${next.replace(/^\n/, '')}`;
    } else {
      next = next.replace(/^[\n ]+/, '');
    }
    out.push(piece);
    rest = next;
  }
  if (rest.trim() && rest.trim() !== '```\n```') out.push(rest);
  return out.filter((p) => p.length > 0);
}
