/**
 * The ONE way a question card becomes a Telegram message (every sender: the Super's own ask, a
 * child's escalated question, the Super chat's AskUserQuestion, the rich multi-question asks, a
 * member routine's question). The owner decides from his phone cold (owner 2026-11-27, "eşşek
 * yüküyle yazı var"), so the message is short and every part is said once:
 *
 *   ❓ <b>title</b>                (no title: the question is the bold line)
 *   <i>project · asker</i>         (a job's name only without a title; never "soruyor", mode or model)
 *   question                       (once; left out when it is the bold line)
 *
 *   ONE sentence of why            (the Super's finding, else the description; <= 160 visible)
 *
 *   <blockquote expandable>Ayrıntı ...</blockquote>   (everything else, folded; none with a report)
 *
 *   <b>[A · ]label</b>             (only options that HAVE a note)
 *   ONE line: its cost sentence    ("Bedeli: ...", <= 80 visible)
 *
 * The layer under it is the partition (D5a): every text part (finding, description, each option
 * note) is cut into units (a sentence of a paragraph or of a list item, or one whole heading,
 * code block, quote or table) and each unit gets exactly ONE place: `open` (in the message),
 * `fold` (inside the folded Ayrıntı), `report` (left to the `--show` report that reached the
 * phone right above) or `mac` (behind "Kalanı Mac'teki kartta.", only when the message is over
 * its limit). Rendering is a pure function of the places, so nothing is said twice and nothing
 * is lost; the formatter never writes "…" (only the clips of the out-of-scope parts keep theirs:
 * a label over 60, a project over 60, a question over 1,500, a title over 200).
 *
 * A drawing carries its letter and label in its caption ("A · label"), the buttons carry the
 * labels; an option's letter is left out when its label already names it ("Yön A: ..."). Every
 * text is redacted; plain parts are HTML-escaped, markdown parts go through the converter.
 */
import { both } from './both.js';
import { TG_TEXT_MAX } from './contract.js';
import { escapeHtml, inline, markdownToTelegramHtml, quoteSafe, redactSecrets, telegramHtmlToPlain } from './format.js';
import type { RoomLang } from './room-lines.js';

export interface AskCardQuestion {
  question: string;
  description?: string;
  options?: readonly { label: string; description?: string; tag?: string }[];
}

export interface AskCardOpts {
  /** The owner's language. */
  lang: RoomLang;
  /** The project that asks, on the italic context line under the bold line. */
  project?: string;
  /** The card's title, drawn bold. */
  title?: string;
  /** The job that asks (a child's brief): on the context line only when there is no title,
   *  its model/effort group dropped (`jobLabel`). */
  job?: string;
  /** Who asks (an AI Team member's name): always on the context line. */
  asker?: string;
  /** Raw HTML before the ❓ (a caller's own marker; already safe). */
  prefix?: string;
  /** Plain text right after the question (" (1/3)"). */
  suffix?: string;
  /** Raw HTML after everything (a hint line; already safe). */
  footer?: string;
  /** Markdown: the Super's own words right before it asked (its finding). When present it is the
   *  source of the one open sentence; the description then goes to the fold. */
  finding?: string;
  /** A `--show` report reached the phone right above: the detail is left to it (no fold). */
  report?: boolean;
  /** Some of the report did not reach the phone: "Kalanı Mac'teki kartta." is said. */
  reportMissed?: boolean;
  /** The message carries the option buttons (default true): only then may the label lines go
   *  when it is over its limit. The Mac-answered text path passes false. */
  keyboard?: boolean;
  /** Test seam: the message limit. */
  max?: number;
}

export type UnitKind = 'para' | 'item' | 'head' | 'fence' | 'quote' | 'table';
export type Place = 'open' | 'fold' | 'report' | 'mac';

/** One unit of a text part: its markdown, its block kind, the block it came from. */
export interface Unit {
  md: string;
  kind: UnitKind;
  block: number;
  /** A list item's first unit carries its marker ("- ", "2. ") and indent. */
  bullet?: string;
}

/** Which text part a unit belongs to: the why source, the other source, an option's note. */
export type PartKey = 'finding' | 'description' | `option:${number}`;
export interface PlacedUnit extends Unit { part: PartKey; place: Place }

export interface AskQuestionOut {
  html: string;
  /** False only when even the floor (head, question, suffix, footer, Mac line) is over `max`. */
  fits: boolean;
  /** Test seam (C3): every unit with its place. */
  placed: PlacedUnit[];
}

const QUESTION_MAX = 1500;
const TITLE_MAX = 200;
const PROJECT_MAX = 60;
const ASKER_MAX = 80;
const JOB_MAX = 80;
const LABEL_MAX = 60;
/** The open why: one sentence up to this many visible characters; longer, cut within WHY_CUT. */
export const WHY_MAX = 160;
const WHY_CUT = 140;
/** An option's open line. */
export const OPTION_MAX = 80;
const OPTION_CUT = 70;

/** The card's own words. `drawingOnMac`: the note an option gets when its drawing did not reach
 *  Telegram (`withDrawingNotes`). */
export const ASK_WORDS = both({
  tr: { question: 'Bir sorum var', details: 'Ayrıntı', restOnMac: "<i>Kalanı Mac'teki kartta.</i>", drawingOnMac: "Çizimi Mac'te (Telegram'a çizilemedi)." },
  en: { question: 'I have a question', details: 'Details', restOnMac: '<i>The rest is on the card on the Mac.</i>', drawingOnMac: "Its drawing is on the Mac (it couldn't be drawn on Telegram)." },
});
const COST_WORD = /^(?:\*\*|__)?(?:bedeli|bedel|maliyet|cost)(?:\*\*|__)?\s*:/iu;

/** Plain text, redacted, cut on a code point (Turkish and emoji survive) with an ellipsis. */
function clip(raw: string | undefined, max: number): string {
  const s = redactSecrets(String(raw ?? '')).replace(/\s+/g, ' ').trim();
  const cps = [...s];
  if (cps.length <= max) return s;
  return max <= 1 ? '' : `${cps.slice(0, max - 1).join('').trimEnd()}…`;
}

/** Like `clip`, but the writer's line breaks stay (spaces inside a line collapse, 3+ breaks → 1 blank line). */
function clipLines(raw: string | undefined, max: number): string {
  const s = redactSecrets(String(raw ?? '')).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t\f\v]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const cps = [...s];
  if (cps.length <= max) return s;
  return max <= 1 ? '' : `${cps.slice(0, max - 1).join('').trimEnd()}…`;
}

/** Visible characters of a markdown line once converted. */
function visibleLen(md: string): number {
  return [...telegramHtmlToPlain(inline(md))].length;
}

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase('tr');

/**
 * A job's name for the context line (D3): its last " · " group goes only when it ends in a
 * `<word>/<word>` pair ("· plan opus/high"; "Rapor · TR/EN çeviri" stays), clipped to 80 visible
 * characters at a word boundary, never with "…".
 */
export function jobLabel(brief: string | undefined): string {
  let s = redactSecrets(String(brief ?? '')).replace(/\s+/g, ' ').trim();
  const i = s.lastIndexOf('·');
  if (i >= 0 && /\S\/\S+$/u.test(s.slice(i + 1).trim()) && !s.slice(i + 1).includes('·')) s = s.slice(0, i).trim();
  const cps = [...s];
  if (cps.length <= JOB_MAX) return s;
  const head = cps.slice(0, JOB_MAX).join('');
  const sp = head.lastIndexOf(' ');
  return (sp > 20 ? head.slice(0, sp) : head).replace(/[\s,;:·–-]+$/u, '');
}

// ─── The partition (D5a) ────────────────────────────────────────────────────

const FENCE = /^[ \t]*(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s+\S/;
const QUOTE = /^\s*>/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const ITEM = /^([ \t]*)([-*+•–]|\d{1,3}[.)])\s+(.*)$/;

/** Ranges a cut never falls inside: code spans, bold spans, links. */
function spans(s: string): [number, number][] {
  const out: [number, number][] = [];
  for (const re of [/`[^`\n]+`/g, /\*\*[^*\n]+?\*\*/g, /__[^_\n]+?__/g, /!?\[[^\]\n]*\]\([^)\n]*\)/g]) {
    for (const m of s.matchAll(re)) out.push([m.index!, m.index! + m[0].length]);
  }
  return out;
}
const inside = (r: [number, number][], at: number): boolean => r.some(([a, b]) => at > a && at < b);

/** A text cut into sentences: an end mark (. ! ? …) and its closing marks, then space, then a
 *  character that is not a lower-case letter. An apostrophe ("17 Kas'ta") or a colon ("Sorun:")
 *  never ends one. */
export function sentences(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  const r = spans(t);
  const out: string[] = [];
  let from = 0;
  const re = /[.!?…]+[)"'»”’]*(\s+)(?=[^\s\p{Ll}])/gu;
  for (const m of t.matchAll(re)) {
    const end = m.index! + m[0].length - m[1].length;
    if (inside(r, end)) continue;
    out.push(t.slice(from, end).trim());
    from = m.index! + m[0].length;
  }
  if (from < t.length) out.push(t.slice(from).trim());
  return out.filter(Boolean);
}

/** A text part → its units, in source order. */
export function partition(source: string | undefined): Unit[] {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const units: Unit[] = [];
  let block = 0;
  let i = 0;
  const whole = (md: string, kind: UnitKind): void => { units.push({ md, kind, block: block++ }); };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const body = [line];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      if (i < lines.length) body.push(lines[i++]);
      whole(body.join('\n'), 'fence');
      continue;
    }
    if (HEADING.test(line)) { whole(line.trim(), 'head'); i++; continue; }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++]);
      whole(body.join('\n'), 'quote');
      continue;
    }
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      const body = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i])) body.push(lines[i++]);
      whole(body.join('\n'), 'table');
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const text = [item[3]];
      i++;
      // An indented line right under an item continues it.
      while (i < lines.length && lines[i].trim() && /^[ \t]/.test(lines[i]) && !ITEM.test(lines[i]) && !FENCE.test(lines[i])) text.push(lines[i++].trim());
      const marker = /^\d/.test(item[2]) ? `${item[2]} ` : '- ';
      sentences(text.join(' ')).forEach((s, k) => units.push({ md: s, kind: 'item', block, ...(k === 0 ? { bullet: `${item[1]}${marker}` } : {}) }));
      block++;
      continue;
    }
    const text: string[] = [];
    while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !QUOTE.test(lines[i]) && !ITEM.test(lines[i])
      && !(TABLE_ROW.test(lines[i]) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]))) text.push(lines[i++].trim());
    for (const s of sentences(text.join(' '))) units.push({ md: s, kind: 'para', block });
    block++;
  }
  return units;
}

/** A unit too long to stand open, cut in two (D4/D6): at the last ", ; —" within `within`
 *  visible characters, else the last word boundary, never inside a span. Null: no cut. */
function cutUnit(u: Unit, within: number, limit: number): [Unit, Unit] | null {
  const r = spans(u.md);
  let best = -1;
  let word = -1;
  for (let k = 1; k < u.md.length; k++) {
    if (inside(r, k)) continue;
    const ch = u.md[k - 1];
    if (u.md[k] !== ' ') continue;
    if (visibleLen(u.md.slice(0, k)) > within) break;
    if (ch === ',' || ch === ';' || ch === '—') best = k;
    word = k;
  }
  const at = best > 0 ? best : word;
  if (at <= 0) return hardCut(u, limit);
  const a = u.md.slice(0, at).trimEnd();
  const b = u.md.slice(at).trimStart();
  if (!a || !b) return null;
  const { bullet, ...rest } = u;
  return [{ ...rest, md: a, ...(bullet ? { bullet } : {}) }, { ...rest, md: b }];
}

/** A unit with no space to cut at (a long link or path): cut hard so its open part, "…" included,
 *  stays within `within` visible characters. Whole code points only (a surrogate pair, a Turkish
 *  letter with its combining mark stay together); never inside a code, bold or link span (then the
 *  visible text is cut instead). The rest is the second unit. Null when it already fits. */
function hardCut(u: Unit, within: number): [Unit, Unit] | null {
  const cps = [...u.md];
  if (cps.length <= within) return null;
  const r = spans(u.md);
  const offsets: number[] = [];
  let o = 0;
  for (const c of cps) { offsets.push(o); o += c.length; }
  let n = within - 1;
  while (n > 0 && (inside(r, offsets[n]) || /^[\p{M}\u200d\ufe0f]/u.test(cps[n] ?? ''))) n--;
  const mk = (md: string, k: Unit): Unit => ({ ...k, md });
  const { bullet, ...rest } = u;
  if (n <= 0) {
    // The whole start is one span: cut what he sees, as plain text.
    const plain = [...telegramHtmlToPlain(inline(u.md))];
    if (plain.length <= within) return null;
    let m = within - 1;
    while (m > 0 && /^[\p{M}\u200d\ufe0f]/u.test(plain[m] ?? '')) m--;
    if (m <= 0) return null;
    return [{ ...mk(`${plain.slice(0, m).join('')}…`, rest), ...(bullet ? { bullet } : {}) }, mk(plain.slice(m).join(''), rest)];
  }
  return [{ ...mk(`${cps.slice(0, n).join('')}…`, rest), ...(bullet ? { bullet } : {}) }, mk(cps.slice(n).join(''), rest)];
}

/** The units of a part, rendered: units of one block back together, then the converter. */
function renderUnits(units: readonly Unit[], lang: RoomLang): string {
  const md: string[] = [];
  let lastBlock = -1;
  let lastKind: UnitKind | null = null;
  for (const u of units) {
    if (u.block === lastBlock && (u.kind === 'para' || u.kind === 'item')) {
      md[md.length - 1] += ` ${u.md}`;
      continue;
    }
    const text = u.kind === 'item' ? `${u.bullet ?? ''}${u.md}` : u.md;
    // Items of one list stay one list; every other block keeps a blank line from the one above.
    const sep = lastKind === 'item' && u.kind === 'item' && u.bullet ? '\n' : '\n\n';
    md.push(md.length ? `${sep}${text}` : text);
    lastBlock = u.block;
    lastKind = u.kind;
  }
  return quoteSafe(markdownToTelegramHtml(md.join(''), { lang }));
}

/** An open unit, inline in its slot (a list item's marker is left out). */
function renderOpen(u: Unit): string {
  return inline(u.md);
}

// ─── The question ───────────────────────────────────────────────────────────

/** An option as every sender may carry it: a drawing (`preview`, dream-html) beside its note. */
export interface DrawnOption { label: string; description?: string; preview?: string; tag?: string }

/** An option's letter (A, B, C...), by its place in the question: the drawing's caption and the
 *  question's block carry the same one, so he knows which picture is which option. */
export function drawingTag(oi: number): string {
  return String.fromCharCode(65 + Math.max(0, Math.min(25, oi)));
}

/** Which drawing went: question index and option index (never the label: two options may share one). */
export function drawingKey(qi: number, oi: number): string {
  return `${qi}:${oi}`;
}

/** A drawing's own caption: "A · Sade hâline geçsin" (plain text; the sender escapes it). */
export function drawingCaption(oi: number, label: string): string {
  return `${drawingTag(oi)} · ${redactSecrets(label).replace(/\s+/g, ' ').trim()}`;
}

/**
 * An option that carries a drawing says where it is (owner 2026-11-09: an option with only a
 * preview showed nothing on Telegram). `drawn` holds the `drawingKey`s whose picture went:
 * such an option gets its letter (`tag`), the caption its picture carries (owner 2026-11-11:
 * "hangisi sade hangisi?"); with no note it has no block (its picture and its button already
 * say it, owner 2026-11-18). Every other drawing is said to be on the Mac, on its label line.
 */
export function withDrawingNotes<Q extends { options: readonly DrawnOption[] }>(q: Q, qi: number, drawn: ReadonlySet<string>, lang: RoomLang): Q {
  if (!q.options.some((o) => o.preview?.trim())) return q;
  return {
    ...q,
    options: q.options.map((o, oi) => {
      if (!o.preview?.trim()) return o;
      if (drawn.has(drawingKey(qi, oi))) return { ...o, tag: drawingTag(oi) };
      return { ...o, description: o.description?.trim() ? `${ASK_WORDS[lang].drawingOnMac} ${o.description.trim()}` : ASK_WORDS[lang].drawingOnMac };
    }),
  };
}

/** The letter is left out when the label already stands on it ("Yön A", "A)", "A:", "A ·"). */
function letterIn(label: string, tag: string): boolean {
  return label.split(/\s+/).slice(0, 2).some((w) => w.replace(/[^\p{L}\p{N}]+/gu, '') === tag);
}

interface OptionBlock { label: string; note: string; units: PlacedUnit[] }

/** The question message: its HTML, whether it fits, and every unit's place (see the module doc). */
export function formatAskQuestion(q: AskCardQuestion, opts: AskCardOpts): AskQuestionOut {
  const W = ASK_WORDS[opts.lang];
  const max = opts.max ?? TG_TEXT_MAX;
  const keyboard = opts.keyboard !== false;
  const report = !!opts.report;

  // Head (D2).
  const title = clip(opts.title, TITLE_MAX);
  const question = clipLines(q.question, QUESTION_MAX);
  const bold = title || question || W.question;
  const ctx = [clip(opts.project, PROJECT_MAX), clip(opts.asker, ASKER_MAX), title ? '' : jobLabel(opts.job)].filter(Boolean);
  const suffix = opts.suffix ? escapeHtml(opts.suffix) : '';
  const askLine = question && norm(question) !== norm(bold) ? question : '';
  const head = [
    `${opts.prefix ?? ''}❓ <b>${escapeHtml(bold)}</b>${askLine ? '' : suffix}`,
    ...(ctx.length ? [`<i>${escapeHtml(ctx.join(' · '))}</i>`] : []),
    ...(askLine ? [`${escapeHtml(askLine)}${suffix}`] : []),
  ].join('\n');
  const foot = opts.footer ? `\n${opts.footer}` : '';

  // The partition: every unit one place.
  const placed: PlacedUnit[] = [];
  const add = (units: Unit[], part: PartKey, place: Place): PlacedUnit[] => units.map((u) => { const p = { ...u, part, place }; placed.push(p); return p; });
  const finding = opts.finding?.trim() ? redactSecrets(opts.finding) : '';
  const description = q.description?.trim() ? redactSecrets(q.description) : '';
  const whyPart: PartKey = finding ? 'finding' : 'description';
  const whyUnits = partition(finding || description);
  const otherUnits = finding ? partition(description) : [];

  /** One open unit of a part (D4/D6): `pick` chooses it, too long → cut, the rest folded. */
  const openOne = (units: Unit[], pick: number, limit: number, within: number): Unit[] => {
    if (pick < 0) return units;
    const u = units[pick];
    if (visibleLen(u.md) <= limit) return units;
    const cut = cutUnit(u, within, limit);
    return cut ? [...units.slice(0, pick), ...cut, ...units.slice(pick + 1)] : units;
  };
  const textual = (u: Unit): boolean => u.kind === 'para' || u.kind === 'item';
  const whyPick = whyUnits.findIndex(textual);
  const why = openOne(whyUnits, whyPick, WHY_MAX, WHY_CUT);
  const rest: Place = report ? 'report' : 'fold';
  const whyPlaced = why.map((u, k) => ({ u, place: (k === whyPick ? 'open' : rest) as Place }));
  const whyOut = whyPlaced.map(({ u, place }) => add([u], whyPart, place)[0]);
  const otherOut = add(otherUnits, 'description', rest);

  const blocks: OptionBlock[] = [];
  (q.options ?? []).forEach((o, oi) => {
    let note = '';
    let desc = typeof o.description === 'string' ? o.description.trim() : '';
    const drawing = [ASK_WORDS.tr.drawingOnMac, ASK_WORDS.en.drawingOnMac].find((d) => desc.startsWith(d));
    if (drawing) { note = drawing; desc = desc.slice(drawing.length).trim(); }
    if (!desc && !note) return; // no note: no block (18 Nov rule)
    const label = clip(o.label, LABEL_MAX);
    const tag = o.tag && !letterIn(label, o.tag) ? `${o.tag} · ` : '';
    const units = partition(redactSecrets(desc));
    const cost = units.findIndex((u) => COST_WORD.test(u.md));
    const pick = cost >= 0 ? cost : units.findIndex(textual);
    const cutUnits = openOne(units, pick, OPTION_MAX, OPTION_CUT);
    const part: PartKey = `option:${oi}`;
    blocks.push({ label: `${tag}${label}`, note, units: cutUnits.map((u, k) => add([u], part, k === pick ? 'open' : rest)[0]) });
  });

  let labels = true;
  const render = (): string => {
    const sections: string[] = [head];
    const open = whyOut.find((u) => u.place === 'open');
    if (open) sections.push(renderOpen(open));
    const mac = placed.some((u) => u.place === 'mac') || (report && !!opts.reportMissed);
    const fa = whyOut.filter((u) => u.place === 'fold');
    const fb = otherOut.filter((u) => u.place === 'fold');
    const fc = blocks.map((b) => ({ b, units: b.units.filter((u) => u.place === 'fold') })).filter((x) => x.units.length);
    const hasFold = fa.length + fb.length + fc.length > 0;
    if (hasFold) {
      const body = [
        ...(fa.length ? [renderUnits(fa, opts.lang)] : []),
        ...(fb.length ? [renderUnits(fb, opts.lang)] : []),
        ...fc.map(({ b, units }) => `<b>${escapeHtml(b.label)}</b>: ${renderUnits(units, opts.lang)}`),
        ...(mac ? [W.restOnMac] : []),
      ];
      sections.push(`<blockquote expandable><b>${W.details}</b>\n${body.join('\n')}</blockquote>`);
    }
    if (labels) {
      const opt = blocks.map((b) => {
        const line = `<b>${escapeHtml(b.label)}</b>${b.note ? `: ${escapeHtml(b.note)}` : ''}`;
        const o = b.units.find((u) => u.place === 'open');
        return o ? `${line}\n${renderOpen(o)}` : line;
      });
      if (opt.length) sections.push(opt.join('\n\n'));
    } else {
      // The label lines are gone, but "Çizimi Mac'te" must stay: the drawing is nowhere else.
      const notes = blocks.filter((b) => b.note).map((b) => `<b>${escapeHtml(b.label)}</b>: ${escapeHtml(b.note)}`);
      if (notes.length) sections.push(notes.join('\n'));
    }
    if (mac && !hasFold) sections.push(W.restOnMac);
    return `${sections.join('\n\n')}${foot}`;
  };

  // Length (D7): each tier only while over, one unit at a time, never "…".
  let html = render();
  if (html.length > max) {
    const t1 = [
      ...[...blocks].reverse().flatMap((b) => b.units.filter((u) => u.place === 'fold').reverse()),
      ...otherOut.filter((u) => u.place === 'fold').reverse(),
      ...whyOut.filter((u) => u.place === 'fold').reverse(),
    ];
    const t2 = [...blocks].reverse().flatMap((b) => b.units.filter((u) => u.place === 'open'));
    const t3 = whyOut.filter((u) => u.place === 'open');
    // The units go in a fixed order and every one shortens the message, so the first count that
    // fits is found by halving (a few renders), never one render per unit.
    const order = [...t1, ...t2, ...t3];
    const was = order.map((u) => u.place);
    const demoteTo = (n: number): string => { order.forEach((u, i) => { u.place = i < n ? 'mac' : was[i]; }); return render(); };
    let lo = 1;
    let hi = order.length;
    if (order.length && demoteTo(hi).length > max) lo = hi;
    else while (lo < hi) { const mid = (lo + hi) >> 1; if (demoteTo(mid).length <= max) hi = mid; else lo = mid + 1; }
    if (order.length) html = demoteTo(lo);
    if (html.length > max && keyboard && blocks.length) {
      labels = false;
      html = render();
    }
  }
  return { html, fits: html.length <= max, placed };
}

/** The question message as Telegram HTML (`formatAskQuestion(...).html`). */
export function formatAskQuestionHtml(q: AskCardQuestion, opts: AskCardOpts): string {
  return formatAskQuestion(q, opts).html;
}

/**
 * A whole card with no buttons (answered on the Mac): one message per question, the title,
 * job, asker and finding on the first, " (i/n)" on each when there are several, the footer on
 * the last.
 */
export function formatAskCardMessages(questions: readonly AskCardQuestion[], opts: Omit<AskCardOpts, 'suffix'>): string[] {
  const n = questions.length;
  return questions.map((q, i) => formatAskQuestionHtml(q, {
    lang: opts.lang,
    ...(i === 0 ? { title: opts.title, job: opts.job, asker: opts.asker, prefix: opts.prefix, finding: opts.finding } : { prefix: opts.prefix, asker: opts.asker }),
    ...(opts.project ? { project: opts.project } : {}),
    ...(n > 1 ? { suffix: ` (${i + 1}/${n})` } : {}),
    ...(i === n - 1 && opts.footer ? { footer: opts.footer } : {}),
    ...(opts.max ? { max: opts.max } : {}),
    keyboard: false,
  }));
}
