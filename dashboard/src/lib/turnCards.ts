/**
 * The cards a Super turn put on the stage, read back from the turn itself (owner 2026-11-08: "the
 * presentation gets lost; show it visually under the answer, open it on click").
 *
 * The record of what a turn opened is the turn's own transcript: every `dreamcontext super open …`,
 * `super present …` and `super ask … --show` is a Bash call whose result is the server's JSON
 * (`open`: the cards it made or brought back, whole; `present`: the view's card ids; `ask`: the
 * card ids its `show` put up). Nothing new is stored: a tile is derived from that record, so it
 * survives the card going to Others, a reload and a fresh Super session (pattern
 * a-record-kept-by-habit-goes-stale-derive-it-from-facts), and the live stage record only says
 * where the card is now, or that it is gone.
 *
 * A turn runs from one owner (or event) message to the next; its cards go under the LAST text the
 * Super wrote in it, which is its answer. Cards of a turn that wrote no answer go under the next one.
 */

import { sha1Hex } from './sha1';
import { boardCardFields, type BoardFocus, type DesignShown } from './designShown';

/** What a turn's own record says about one card it showed. */
export interface KnownCard { id: string; kind: string; ref: string; title?: string; /** What a board card showed: the same screens, or the same place, come back with it. */ design?: { screens: DesignShown[] }; focus?: BoardFocus }

/** What one Super turn showed on the stage, in the order it showed it. */
export interface TurnCards {
  /** Card ids, first-shown order, no repeats. */
  ids: string[];
  /** The cards `open` returned whole (present and ask only name ids). */
  known: Record<string, KnownCard>;
  /** The group an `open` put a card into, by card id. */
  groupOf: Record<string, string>;
}

/** The slice of a transcript item this module reads (chatSession's ChatItem fits). */
export type TurnItem =
  | { kind: 'user'; id: string; text?: string; stageMedia?: unknown }
  | { kind: 'text'; id: string; text?: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; status: string; result?: unknown }
  | { kind: string; id: string };

/** A Super stage verb that shows cards, as the CLI spells it (any prefix: `npx`, an env, `&&`). */
const SHOW_VERB = /\bsuper\s+(?:open|present|ask|queue\s+ask)\b/;

/** At most this many tiles under one answer: a turn that opened a whole folder still reads. */
export const MAX_TURN_CARDS = 8;

function commandOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const c = (input as Record<string, unknown>).command;
  return typeof c === 'string' ? c : null;
}

function resultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) {
    return result.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n');
  }
  return '';
}

/** Every top-level JSON object in `text` (the CLI prints each verb's result pretty, one after
 *  another when the Super chains verbs with `&&`). Strings are skipped so a brace inside a title
 *  never unbalances the scan; an object that does not parse is left out. */
export function jsonObjectsIn(text: string): Record<string, unknown>[] {
  return scanObjects(text).whole;
}

/**
 * The scan behind `jsonObjectsIn`. `nested` holds the complete objects found INSIDE a top-level
 * object that never closed: a reopened conversation replays each tool result cut at 4000
 * characters (transcript-history.ts), so a long `open` keeps its first cards whole even though
 * the result as a whole no longer parses.
 */
export function scanObjects(text: string): { whole: Record<string, unknown>[]; nested: Record<string, unknown>[] } {
  const whole: Record<string, unknown>[] = [];
  let nested: Record<string, unknown>[] = [];
  const parse = (from: number, to: number): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(text.slice(from, to + 1));
      return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
    } catch { return null; }
  };
  const starts: number[] = [];
  let inner: Record<string, unknown>[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { if (starts.length) inString = true; continue; }
    if (ch === '{') { starts.push(i); continue; }
    if (ch === '}' && starts.length) {
      const from = starts.pop()!;
      const v = parse(from, i);
      if (!starts.length) {
        if (v) whole.push(v);
        inner = [];
      } else if (v) inner.push(v);
    }
  }
  // A top-level object still open at the end: what closed inside it is all there is.
  if (starts.length) nested = inner;
  return { whole, nested };
}

/** The stage record itself (`super state`), never a show verb's answer: its cards are not this turn's. */
const isStateDump = (r: Record<string, unknown>) => 'queue' in r || 'children' in r || 'enabled' in r;

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;

function knownOf(v: unknown): KnownCard | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!isId(o.id) || typeof o.kind !== 'string' || typeof o.ref !== 'string') return null;
  return { id: o.id, kind: o.kind, ref: o.ref, ...(typeof o.title === 'string' && o.title ? { title: o.title } : {}), ...boardCardFields(o) };
}

/** The keys a `present` reply may carry. MIRRORS `PRESENT_REPLY_KEYS` in src/server/routes/super.ts
 *  (view, kept + its note, queued, and reportWindow's window/windowNote; drift-tested in
 *  super-present-queue-window.test.ts). Another key means another verb's answer, not a present. */
export const PRESENT_REPLY_KEYS: ReadonlySet<string> = new Set(['view', 'kept', 'note', 'queued', 'window', 'windowNote']);

/** Fold one verb's result object into the turn. */
function addResult(turn: TurnCards, r: Record<string, unknown>): void {
  const add = (id: string) => { if (!turn.ids.includes(id)) turn.ids.push(id); };
  if (isStateDump(r)) return;
  // `open`: the cards whole (it answers `container` beside `containers`), and the group they went into.
  if (Array.isArray(r.containers) && r.container && typeof r.container === 'object') {
    const group = r.group && typeof r.group === 'object' ? (r.group as Record<string, unknown>).id : undefined;
    for (const raw of r.containers) {
      const k = knownOf(raw);
      if (!k) continue;
      turn.known[k.id] = k;
      if (isId(group)) turn.groupOf[k.id] = group;
      add(k.id);
    }
  }
  // `present`: the view it set, or, when it joined the presentation queue, the cards that wait (its
  // view is then the presentation still on screen, never this turn's).
  const view = r.view && typeof r.view === 'object' ? r.view as Record<string, unknown> : null;
  const queued = r.queued && typeof r.queued === 'object' ? r.queued as Record<string, unknown> : null;
  if (view && !Array.isArray(r.containers) && Object.keys(r).every((k) => PRESENT_REPLY_KEYS.has(k))) {
    if (queued) { if (Array.isArray(queued.cards)) for (const id of queued.cards) if (isId(id)) add(id); }
    else if (view.mode === 'present' && Array.isArray(view.cards)) for (const id of view.cards) if (isId(id)) add(id);
  }
  // `open --present`: the cards it presented (the view), or the ones that wait in the queue.
  const presented = r.presented && typeof r.presented === 'object' ? r.presented as Record<string, unknown> : null;
  if (presented && Array.isArray(presented.cards)) for (const id of presented.cards) if (isId(id)) add(id);
  if (queued && !view && Array.isArray(queued.cards)) for (const id of queued.cards) if (isId(id)) add(id);
  // `ask --show`: the cards its question put up.
  const show = r.show && typeof r.show === 'object' ? r.show as Record<string, unknown> : null;
  if (show && Array.isArray(show.cards)) for (const id of show.cards) if (isId(id)) add(id);
}

// ─── The command itself: what `super open` was asked to show ────────────────────────────────

/** The kinds whose card id is `<kind>-<sha1(ref)>` of the ref exactly as written (a project file). */
const FILE_KINDS: ReadonlySet<string> = new Set(['image', 'pdf', 'video', 'board']);
/** `super open` flags that take a value (src/cli/commands/super.ts). */
const OPEN_VALUE_FLAGS: ReadonlySet<string> = new Set(['--group', '--shape', '--size', '--title', '--titles', '--for', '--at']);


/**
 * A shell command line as words and operators (`&&`, `||`, `;`, `|`, a newline), quotes removed,
 * `$NAME` / `${NAME}` filled from `NAME=value` set earlier on the same line (the Super writes
 * `D=dir && super open image $D/a.png`). A word naming a variable it never set is `null`: unknown.
 */
export function shellParts(line: string): Array<{ word: string | null } | { op: string }> {
  const vars = new Map<string, string>();
  const out: Array<{ word: string | null } | { op: string }> = [];
  let i = 0;
  let atStart = true; // the next word starts a simple command (an assignment may stand there)
  const expand = (name: string, known: { ok: boolean }): string => {
    const v = vars.get(name);
    if (v === undefined) { known.ok = false; return ''; }
    return v;
  };
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\n' || ch === ';') { out.push({ op: ';' }); atStart = true; i += 1; continue; }
    // Any other blank (a space, a tab, \r, NBSP, a Unicode space) only separates words.
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '&' && line[i + 1] === '&') { out.push({ op: '&&' }); atStart = true; i += 2; continue; }
    if (ch === '|') { const two = line[i + 1] === '|'; out.push({ op: two ? '||' : '|' }); atStart = true; i += two ? 2 : 1; continue; }
    if (ch === '&' || ch === '<' || ch === '>' || ch === '(' || ch === ')') {
      // A redirect's target or a subshell parenthesis: not a word of the command.
      i += 1;
      if (ch === '>' || ch === '<') { while (line[i] === '>' || line[i] === '&') i += 1; while (line[i] === ' ') i += 1; while (i < line.length && !/[\s;&|]/.test(line[i])) i += 1; }
      continue;
    }
    let word = '';
    const known = { ok: true };
    const from = i;
    while (i < line.length && !/[\s;&|<>()]/.test(line[i])) {
      const c = line[i];
      if (c === "'") { const end = line.indexOf("'", i + 1); if (end < 0) { word += line.slice(i + 1); i = line.length; break; } word += line.slice(i + 1, end); i = end + 1; continue; }
      if (c === '\\') { word += line[i + 1] ?? ''; i += 2; continue; }
      if (c === '"') {
        i += 1;
        while (i < line.length && line[i] !== '"') {
          if (line[i] === '\\' && /["\\$`]/.test(line[i + 1] ?? '')) { word += line[i + 1]; i += 2; continue; }
          if (line[i] === '$') { const m = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/.exec(line.slice(i)); if (m) { word += expand(m[1] ?? m[2], known); i += m[0].length; continue; } }
          word += line[i]; i += 1;
        }
        i += 1;
        continue;
      }
      if (c === '$') {
        const m = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/.exec(line.slice(i));
        if (m) { word += expand(m[1] ?? m[2], known); i += m[0].length; continue; }
        if (line[i + 1] === '(') { known.ok = false; let depth = 0; for (; i < line.length; i += 1) { if (line[i] === '(') depth += 1; else if (line[i] === ')') { depth -= 1; if (!depth) { i += 1; break; } } } continue; }
      }
      word += c; i += 1;
    }
    // Never stand still: a character no branch above reads is skipped.
    if (i === from) { i += 1; continue; }
    // `2>&1`, `1>/dev/null`: a file descriptor's number, not a word (the redirect is skipped next).
    if (/^\d+$/.test(word) && (line[i] === '>' || line[i] === '<')) continue;
    const assign = atStart ? /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word) : null;
    if (assign && known.ok) { vars.set(assign[1], assign[2]); continue; }
    atStart = false;
    out.push({ word: known.ok ? word : null });
  }
  return out;
}

/**
 * The file cards a `super open <kind> <ref…>` command asked for, named the way the server names
 * them (`<kind>-<sha1(ref)[0..12]>`, containerIdFor), each with its `--title` / `--titles` label.
 * The command is the record that survives whatever the Super did to the answer (`| jq`, `| head`,
 * `> /dev/null`): the phone draws the pictures from it even when the result names none of them.
 */
export function openedByCommand(command: string): KnownCard[] {
  const parts = shellParts(command);
  const cards: KnownCard[] = [];
  for (let at = 0; at < parts.length; at += 1) {
    const p = parts[at];
    if (!('word' in p) || p.word !== 'super') continue;
    const verb = parts[at + 1];
    if (!verb || !('word' in verb) || verb.word !== 'open') continue;
    const kindPart = parts[at + 2];
    const kind = kindPart && 'word' in kindPart ? kindPart.word : null;
    if (!kind || !FILE_KINDS.has(kind)) continue;
    const refs: Array<string | null> = [];
    let title: string | undefined;
    let titles: string[] = [];
    let j = at + 3;
    for (; j < parts.length; j += 1) {
      const q = parts[j];
      if (!('word' in q)) break;
      const w = q.word;
      if (w !== null && w.startsWith('--')) {
        const [flag, inline] = w.includes('=') ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w, undefined];
        if (OPEN_VALUE_FLAGS.has(flag)) {
          const value = inline ?? (() => { const n = parts[j + 1]; j += 1; return n && 'word' in n ? n.word : null; })();
          if (flag === '--title' && value) title = value;
          if (flag === '--titles' && value) titles = value.split('|').map((t) => t.trim());
        }
        continue;
      }
      refs.push(w);
    }
    at = j;
    refs.forEach((ref, n) => {
      // A ref the line cannot spell out ($(…), a variable set elsewhere) is not guessed.
      if (ref === null || !serverTakesRef(kind, ref)) return;
      const clean = ref;
      const label = refs.length === 1 ? (title ?? titles[0]) : titles[n];
      const id = `${kind}-${sha1Hex(clean).slice(0, 12)}`;
      if (cards.some((c) => c.id === id)) return;
      cards.push({ id, kind, ref: clean, ...(label ? { title: label } : {}) });
    });
  }
  return cards;
}

/** A ref the server's `refFor` takes as written (src/server/routes/super.ts): project-relative,
 *  no `.`, `..` or empty step, no backslash, the kind's extension. Any other it refuses, so it
 *  never becomes a card here either. MIRRORS refFor and owner-file.ts / board-ref.ts's patterns. */
export function serverTakesRef(kind: string, ref: string): boolean {
  if (!ref || ref.length > 1024 || ref.startsWith('/') || ref.startsWith('-') || ref.includes('\\')) return false;
  if (ref.split('/').some((s) => s === '' || s === '.' || s === '..')) return false;
  if (kind === 'image') return /\.(png|jpe?g|gif|webp|svg)$/i.test(ref);
  if (kind === 'pdf') return /\.pdf$/i.test(ref);
  if (kind === 'video') return /\.(mp4|m4v|mov|webm)$/i.test(ref);
  if (kind === 'board') return /\.excalidraw(\.md)?$/i.test(ref);
  return false;
}

/** A refused or failed verb: its answer carries an error (the CLI prints the server's refusal), or
 *  it printed JSON of which nothing says it opened (`jq '{presented,queued,view}'` of a refusal is
 *  all nulls; a successful `open` always answers its `view`). No JSON at all (`> /dev/null && echo ok`)
 *  counts as opened unless an error word shows. */
function refused(text: string, objects: readonly Record<string, unknown>[]): boolean {
  if (objects.some((r) => typeof r.error === 'string' || r.ok === false)) return true;
  if (objects.length && !objects.some((r) => ['view', 'container', 'containers', 'presented', 'queued'].some((k) => r[k] !== null && r[k] !== undefined))) return true;
  return /"error"\s*:|\b(?:invalid_ref|invalid_args|unknown_file|unknown_board|not_found)\b|^error\b/im.test(text);
}

/** What one finished tool call showed, or null when it is not a stage verb that showed anything. */
export function cardsOfCall(item: { name: string; input: unknown; status: string; result?: unknown }): TurnCards | null {
  if (item.status !== 'done' || item.result === undefined) return null;
  const command = commandOf(item.input);
  if (!command || !SHOW_VERB.test(command)) return null;
  const turn: TurnCards = { ids: [], known: {}, groupOf: {} };
  const text = resultText(item.result);
  const { whole, nested } = scanObjects(text);
  for (const r of whole) addResult(turn, r);
  // A result cut short on replay: its complete cards (and a group naming them) still count.
  if (nested.length && /\bsuper\s+open\b/.test(command)) {
    for (const r of nested) {
      if (isStateDump(r)) continue;
      const k = knownOf(r);
      if (k && !/^grp-/.test(k.id)) { turn.known[k.id] = k; if (!turn.ids.includes(k.id)) turn.ids.push(k.id); }
    }
    for (const r of nested) {
      if (isId(r.id) && /^grp-/.test(r.id) && Array.isArray(r.cards)) {
        for (const id of r.cards) if (isId(id) && turn.known[id]) turn.groupOf[id] = r.id;
      }
    }
  }
  // The command names the files `open` was given: their cards are known even when the answer was
  // filtered down to a few keys (`| jq '{presented,queued}'`) or thrown away. Only when the verb
  // was not refused, and never a file the result did not name when it did name cards.
  if (/\bsuper\s+open\b/.test(command) && !refused(text, whole)) {
    const named = turn.ids.length > 0 && !nested.length; // a cut answer named only its first cards
    for (const k of openedByCommand(command)) {
      if (named && !turn.ids.includes(k.id) && !turn.known[k.id]) continue;
      if (!turn.known[k.id]) turn.known[k.id] = k;
      else if (!turn.known[k.id].title && k.title) turn.known[k.id] = { ...turn.known[k.id], title: k.title };
      if (!turn.ids.includes(k.id)) turn.ids.push(k.id);
    }
  }
  return turn.ids.length ? turn : null;
}

/** A finished call's result never changes: read once per item object (a re-render reads none). */
const callCache = new WeakMap<object, TurnCards | null>();
function cachedCardsOfCall(item: { name: string; input: unknown; status: string; result?: unknown }): TurnCards | null {
  if (item.status !== 'done') return null;
  if (callCache.has(item)) return callCache.get(item) ?? null;
  const found = cardsOfCall(item);
  callCache.set(item, found);
  return found;
}

function merge(into: TurnCards, add: TurnCards): void {
  for (const id of add.ids) if (!into.ids.includes(id)) into.ids.push(id);
  Object.assign(into.known, add.known);
  Object.assign(into.groupOf, add.groupOf);
}

/** A turn's boundary: what the owner (or the server, for an event) sent. A stage strip is not one,
 *  nor a steer (his words folded into the turn that is running). */
function startsTurn(it: TurnItem): boolean {
  const u = it as { stageMedia?: unknown; steered?: unknown };
  return it.kind === 'user' && !u.stageMedia && !u.steered;
}

/**
 * Each answer that showed cards, by its text item's id. `items` is the whole conversation in
 * order (history then live). A card's record (`known`) is read from anywhere earlier in the
 * conversation too, so a `present` of a card an earlier turn opened still has its name.
 */
export function turnCardsByAnswer(items: readonly TurnItem[]): Map<string, TurnCards> {
  const out = new Map<string, TurnCards>();
  const everKnown: Record<string, KnownCard> = {};
  let turn: TurnCards | null = null;
  let answer: string | null = null;
  // A stretch that showed cards but wrote no answer yet (a steer replayed as a plain message after
  // a reload, an event turn that only opened) keeps its cards for the next answer: never dropped.
  const flush = () => {
    if (!turn || !answer) { answer = null; return; }
    if (turn.ids.length) {
      for (const id of turn.ids) if (!turn.known[id] && everKnown[id]) turn.known[id] = everKnown[id];
      turn.ids = turn.ids.slice(0, MAX_TURN_CARDS);
      out.set(answer, turn);
    }
    turn = null;
    answer = null;
  };
  for (const it of items) {
    if (startsTurn(it)) { flush(); continue; }
    if (it.kind === 'text') {
      if ((it as { text?: string }).text?.trim()) answer = it.id;
      continue;
    }
    if (it.kind !== 'tool') continue;
    const found = cachedCardsOfCall(it as { name: string; input: unknown; status: string; result?: unknown });
    if (!found) continue;
    Object.assign(everKnown, found.known);
    if (!turn) turn = { ids: [], known: {}, groupOf: {} };
    merge(turn, found);
  }
  flush();
  return out;
}

/**
 * The answer that brought a presentation (task super-sahnesinde-sunum-sirasi, AC3): the LAST answer
 * whose turn showed any of `cards`, so a re-presented set lands on its newest answer. Null when no
 * answer in the transcript showed them (cut from history, another session): nothing to scroll to.
 */
export function answerForCards(byAnswer: ReadonlyMap<string, TurnCards>, cards: readonly string[]): string | null {
  if (!cards.length) return null;
  const want = new Set(cards);
  let found: string | null = null;
  for (const [answer, turn] of byAnswer) if (turn.ids.some((id) => want.has(id))) found = answer;
  return found;
}

// ─── Tiles: the turn's cards against the stage as it is now ─────────────────────────────────

/** The slice of the live stage record a tile reads. */
export interface StageNow {
  containers: ReadonlyArray<{ id: string; kind: string; ref: string; title?: string; place: string; design?: { screens: DesignShown[] }; focus?: BoardFocus }>;
  groups: ReadonlyArray<{ id: string; name: string; cards: readonly string[]; place: string }>;
}

export type TurnTile =
  /** One card, on the record (`live`) or only in the turn's own record (no live stage known). */
  | { kind: 'card'; key: string; card: KnownCard; place?: string }
  /** Cards of one group the turn showed: one tile, the group's first shown card as its face. */
  | { kind: 'group'; key: string; group: { id: string; name: string; place: string }; cards: KnownCard[] }
  /** Cards the stage no longer holds (the owner closed them): drawn from the turn's own record, a
   *  click opens them again; cards the turn grouped come back as one tile. Only when the file
   *  behind it is gone does the window draw a quiet "closed" line instead. */
  | { kind: 'reopen'; key: string; cards: KnownCard[]; name?: string };

/**
 * The tiles under an answer. With the live record (`now`), a card still there is drawn as it is
 * now (its title, its place), cards still together in one group become that group's tile, and
 * cards gone from the record become `reopen` tiles (one per group the turn put them in). Without
 * one (a surface that holds no stage record), the turn's own record draws each card it knows.
 * A card the turn cannot name (a `present` of a card opened before this conversation) is left out.
 */
export function turnTiles(turn: TurnCards, now: StageNow | null): TurnTile[] {
  const tiles: TurnTile[] = [];
  const doneGroups = new Set<string>();
  const reopenAt = new Map<string, number>(); // the turn's group id -> index of its reopen tile
  for (const id of turn.ids) {
    const known = turn.known[id];
    if (!now) {
      if (known) tiles.push({ kind: 'card', key: id, card: known });
      continue;
    }
    const live = now.containers.find((k) => k.id === id);
    if (!live) {
      if (!known) continue;
      const g = turn.groupOf[id];
      const at = g !== undefined ? reopenAt.get(g) : undefined;
      if (at !== undefined) { (tiles[at] as Extract<TurnTile, { kind: 'reopen' }>).cards.push(known); continue; }
      if (g !== undefined) reopenAt.set(g, tiles.length);
      tiles.push({ kind: 'reopen', key: `reopen:${g ?? id}`, cards: [known] });
      continue;
    }
    const card: KnownCard = { id, kind: live.kind, ref: live.ref, ...(live.title || known?.title ? { title: live.title || known?.title } : {}), ...boardCardFields(live) };
    const group = now.groups.find((g) => g.cards.includes(id));
    // A group tile only for cards the turn showed together (two or more still in it).
    const together = group ? turn.ids.filter((x) => group.cards.includes(x) && now.containers.some((k) => k.id === x)) : [];
    if (group && together.length >= 2) {
      if (doneGroups.has(group.id)) continue;
      doneGroups.add(group.id);
      const cards = together.map((x) => {
        const k = now.containers.find((c) => c.id === x)!;
        return { id: x, kind: k.kind, ref: k.ref, ...(k.title ? { title: k.title } : {}), ...boardCardFields(k) };
      });
      tiles.push({ kind: 'group', key: group.id, group: { id: group.id, name: group.name, place: group.place }, cards });
      continue;
    }
    tiles.push({ kind: 'card', key: id, card, place: live.place });
  }
  return tiles;
}

/**
 * The pictures of a turn that presented two or more of them on their own (no group, all still on
 * the record): ONE presentation, one chat row "<name> · n resim · Aç" (owner 25 Nov, "bir sunum
 * bir sekme"). Null for anything else (a group has its own tile, a page beside a picture stays two).
 */
export function presentRowCards(tiles: readonly TurnTile[]): KnownCard[] | null {
  if (tiles.length < 2) return null;
  const cards: KnownCard[] = [];
  for (const t of tiles) {
    if (t.kind !== 'card' || t.card.kind !== 'image') return null;
    cards.push(t.card);
  }
  return cards;
}

/**
 * A tile that is a presentation of two or more pictures (a group the Super presented, the same
 * group after he closed it): like the loose row above, it says "<name> · n resim · Aç" and opens
 * as a presentation on every surface with a stage, the phone too, never one picture full screen
 * (owner 25-26 Nov, "bir sunum bir sekme", "önce sonra tek bir tab olmalı").
 */
export function isPresentationTile(tile: TurnTile): boolean {
  if (tile.kind === 'card') return false;
  return tile.cards.length >= 2 && tile.cards.every((c) => c.kind === 'image');
}

/** What the owner's own open (`POST /api/super/open`) takes to bring a closed card back: a kind
 *  and a ref, or a project file by its path. Null for a card he cannot open himself (a chat, a
 *  browser, a member): those never come back from a tile. */
export function reopenBody(card: KnownCard): { kind: 'web' | 'knowledge' | 'task' | 'insight' | 'whiteboard'; ref: string; design?: { screens: DesignShown[] }; focus?: BoardFocus } | { path: string } | null {
  if (card.kind === 'web' || card.kind === 'knowledge' || card.kind === 'task' || card.kind === 'insight' || card.kind === 'whiteboard') return { kind: card.kind, ref: card.ref, ...boardCardFields(card) };
  if (card.kind === 'image' || card.kind === 'pdf' || card.kind === 'video' || card.kind === 'board') return { path: card.ref };
  return null;
}

/** A card that stands on a file of the project (its file can be gone): a picture, a PDF, a clip,
 *  a board, a project page. A web page off this machine, a task or an insight is not. */
export function isProjectFileCard(card: Pick<KnownCard, 'kind' | 'ref'>): boolean {
  if (card.kind === 'image' || card.kind === 'pdf' || card.kind === 'video' || card.kind === 'board') return true;
  return card.kind === 'web' && !/^[a-z][a-z0-9+.-]*:/i.test(card.ref);
}

/** A tile's own name: the card's title, else its file name, else what it points at. */
export function cardName(card: KnownCard): string {
  if (card.title) return card.title;
  const tail = card.ref.split(/[?#]/)[0].split('/').filter(Boolean).pop();
  return tail || card.ref;
}

/** The same cards, named the same: an answer can keep its object (and skip a re-render). */
export function sameTurnCards(a: TurnCards, b: TurnCards): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The stage move a tile's click asks for (the layout patch AgentSurface applies). */
export type BringPatch =
  | { cards?: Array<{ id: string; place: 'float' }>; view: { mode: 'half'; card: string } }
  | { cards?: Array<{ id: string; place: 'float' }>; view: { mode: 'present'; cards: string[] } };

/**
 * What bringing a tile back does: a card is shown side by side, a group presented whole (its first
 * cards, as its "Open all"), and either one comes out of Others first. Null when the stage no
 * longer holds it: the click then does nothing, and the tile already reads "closed".
 * `presentable` is the group's present set (superTypes `groupPresentCards`).
 */
export function bringPatch(
  target: { card: string } | { group: string }, now: StageNow,
  presentable: (g: StageNow['groups'][number]) => string[],
): BringPatch | null {
  if ('group' in target) {
    const g = now.groups.find((x) => x.id === target.group);
    const cards = g ? presentable(g) : [];
    if (!g || !cards.length) return null;
    return { ...(g.place === 'others' ? { cards: [{ id: g.id, place: 'float' as const }] } : {}), view: { mode: 'present', cards } };
  }
  const c = now.containers.find((k) => k.id === target.card);
  if (!c) return null;
  return { ...(c.place === 'others' ? { cards: [{ id: c.id, place: 'float' as const }] } : {}), view: { mode: 'half', card: c.id } };
}
