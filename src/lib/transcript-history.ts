/**
 * transcript-history — parse a Claude Code transcript JSONL into replayable
 * items.
 *
 * Extracted from `server/routes/agent-chat.ts` (which still re-exports it, so
 * its callers and tests are unchanged) because three surfaces now need the
 * same answer to "what happened in that session": the chat view replaying a
 * resumed conversation, the dashboard showing what an unattended automation
 * did, and `dreamcontext automations session` doing the same from a terminal.
 * A second parser for the third caller would drift from this one within a
 * release, and this file's whole reason for existing is that it is tolerant of
 * a log format written by a DIFFERENT program than ours.
 *
 * Pure: no I/O, no fs, no http. That is what lets the CLI use it without
 * pulling the server in.
 */
import { narrationText } from './narration.js';

/** One replayed transcript item — the wire shape of `chat-history`'s `items`, mirroring the
 *  client's ChatItem vocabulary (chatSession.ts) minus live-only bookkeeping. */
export interface ChatHistoryItem {
  kind: 'user' | 'text' | 'thinking' | 'tool' | 'compact';
  uuid?: string;
  text?: string;
  toolUseId?: string;
  name?: string;
  input?: unknown;
  status?: 'done' | 'error';
  result?: unknown;
  /** When the transcript wrote this row, epoch ms. Absent when the row carries no timestamp. */
  at?: number;
  /** A tool's result row time, epoch ms: when the call finished. */
  endAt?: number;
  /** A `compact` item: what started it and the window before and after. Its `text` is the raw
   *  summary Claude Code wrote, which the client trims for display. */
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  /** A `user` item the Telegram hub injected (B2): its server block said `via="telegram"`, and
   *  `ref` is that block's ref, the one the Super's `re:` answer names. */
  source?: 'telegram';
  ref?: string;
  /** A dictated `user` item: the ref of its `<voice-take>` block (its audio, the phone's bubble). */
  voiceTake?: string;
}

/** The server's Telegram owner block (`ownerMsgBlock(text, {ref, via})`), a whole text block.
 *  Only the block the server wrote counts: a text that merely contains the words is the owner's. */
const TELEGRAM_BLOCK_RE = /^<owner-msg ref="([0-9a-z]{6})"(?: parts="[0-9a-z ]{6,}")? via="telegram"\/>$/;

/** The Telegram ref of an owner turn's blocks, or null: the trailing server block, never the
 *  first text block (the owner's own words come first, C4). */
export function telegramRefOfBlocks(blocks: readonly unknown[]): string | null {
  let found: string | null = null;
  for (let i = 1; i < blocks.length; i++) {
    const b = blocks[i];
    const t = typeof b === 'string' ? b : b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' ? (b as { text?: unknown }).text : null;
    if (typeof t !== 'string') continue;
    const m = TELEGRAM_BLOCK_RE.exec(t.trim());
    if (m) { found = m[1]; break; }
  }
  return found;
}

/** The server's dictated-take block (`voiceTakeBlock`), a whole text block. */
const VOICE_TAKE_BLOCK_RE = /^<voice-take ref="(vt_[0-9a-f]{32})"[^<>]*\/>$/;

/** The take ref of a dictated owner turn's blocks, or null: a block after his words, never the
 *  first (the words come first). */
export function voiceTakeRefOfBlocks(blocks: readonly unknown[]): string | null {
  for (let i = 1; i < blocks.length; i++) {
    const b = blocks[i];
    const t = typeof b === 'string' ? b : b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' ? (b as { text?: unknown }).text : null;
    if (typeof t !== 'string') continue;
    const m = VOICE_TAKE_BLOCK_RE.exec(t.trim());
    if (m) return m[1];
  }
  return null;
}

/** A transcript row's own `timestamp`, as epoch ms, or undefined. Never 0: that is no time. */
function rowTime(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Ceiling on replayed items — a months-old conversation can hold thousands of entries;
 *  the tail is what a returning user needs (and rewind targets live there too). */
export const HISTORY_MAX_ITEMS = 500;

/**
 * The openings of the server's continue turn after a context handoff (context-watch.ts
 * `handoffContinuePrompt`: a Super's, a Super child's, a task's). Written on the user role by the
 * server, so the transcript holds it as if typed; a drift test pins it to the builder.
 */
const HANDOFF_CONTINUE_RE = /^Handoff: (?:you are the Super Agent's fresh session|you are this Super child's fresh session|continue task )/;

/** Is this user text the server's handoff continue turn (never the owner's words)? */
export function isHandoffContinueText(text: string): boolean {
  return HANDOFF_CONTINUE_RE.test(text.trimStart());
}
/** Per-value ceiling for tool inputs/results (a single Read result can be hundreds of KB —
 *  pointless over the seed payload; the collapsible card shows the head + a truncation mark). */
export const HISTORY_MAX_VALUE_CHARS = 4000;

export function truncateValue(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  if (typeof v === 'string') {
    return v.length > HISTORY_MAX_VALUE_CHARS ? v.slice(0, HISTORY_MAX_VALUE_CHARS) + '\n… [truncated]' : v;
  }
  try {
    const s = JSON.stringify(v);
    if (s.length <= HISTORY_MAX_VALUE_CHARS) return v;
    return s.slice(0, HISTORY_MAX_VALUE_CHARS) + '… [truncated]';
  } catch { return String(v); }
}

/**
 * The text a HUMAN typed in one `user` transcript entry — `''` when the entry is not a
 * human prompt at all: a tool result, a meta/synthetic entry, or a `<…>`-wrapped command
 * stub / system reminder / caveat block (the CLI writes several of those as ordinary
 * `user` entries).
 *
 * Shared by the transcript REPLAY below and the past-sessions index
 * (`transcript-sessions.ts`), so "what counts as something the user said" is decided in
 * exactly ONE place. The two disagreeing is how a resumed conversation replays clean while
 * the same session shows up in the history picker titled `<command-name>clear</command-name>`.
 *
 * Does NOT apply the `isSidechain` guard — that one means opposite things in a parent
 * transcript and in a sub-agent's own file, so it stays with each caller (see the note in
 * {@link parseTranscriptHistory}).
 */
export function userPromptOf(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const o = obj as {
    type?: unknown; isMeta?: unknown; isSynthetic?: unknown;
    message?: { content?: unknown };
  };
  if (o.type !== 'user') return '';
  if (o.isMeta === true || o.isSynthetic === true) return '';
  // A compaction's summary: written as a `user` entry, never typed by anyone.
  if ((o as { isCompactSummary?: unknown }).isCompactSummary === true) return '';
  const content = o.message?.content;
  if (typeof content === 'string') {
    const text = content.trim();
    return text && !text.startsWith('<') ? text : '';
  }
  if (!Array.isArray(content)) return '';
  const texts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as { type?: unknown; text?: unknown };
    if (b.type !== 'text' || typeof b.text !== 'string') continue;
    const t = b.text.trim();
    if (t && !t.startsWith('<')) texts.push(t);
  }
  return texts.join('\n').trim();
}

/**
 * Parse a Claude Code transcript JSONL into replayable history items. Exported pure for
 * unit tests. Tolerates every foreign entry type (`summary`, `file-history-snapshot`,
 * queued-command stubs, …) and malformed lines by skipping them — a transcript is an
 * append-only log written by a different program version than ours, so unknown shapes are
 * the NORM, not an error. Filters what a human never typed: meta/synthetic entries and
 * `<`-wrapped command/reminder stubs.
 *
 * `opts.sidechain` says WHICH transcript this is, because the same parser reads both and the
 * `isSidechain` marker means opposite things in each: in a PARENT transcript it marks another
 * agent's turns (drop them — see the guard below), while in a SUB-AGENT's own file every entry
 * carries it and dropping them would empty the drill-in. Default false = parent.
 */
export function parseTranscriptHistory(raw: string, opts: TranscriptHistoryOptions = {}): ChatHistoryItem[] {
  return parseTranscriptHistoryEx(raw, opts).items;
}

export interface TranscriptHistoryOptions {
  sidechain?: boolean;
  /** Keep only these item kinds — filtered BEFORE the cap, so a conversation made mostly of tool
   *  calls still returns its words from the start instead of a tail of tool rows. */
  kinds?: readonly ChatHistoryItem['kind'][];
  /** The cap (default {@link HISTORY_MAX_ITEMS}): the newest `max` items are kept. */
  max?: number;
}

/** {@link parseTranscriptHistory}, plus whether the cap dropped older items. */
export function parseTranscriptHistoryEx(
  raw: string,
  opts: TranscriptHistoryOptions = {},
): { items: ChatHistoryItem[]; truncated: boolean } {
  const all = parseAll(raw, opts);
  const kinds = opts.kinds ? new Set(opts.kinds) : null;
  const items = kinds ? all.filter((i) => kinds.has(i.kind)) : all;
  const max = opts.max ?? HISTORY_MAX_ITEMS;
  return items.length > max ? { items: items.slice(-max), truncated: true } : { items, truncated: false };
}

/** Words-only reads skip every line that cannot hold a user prompt or an assistant text
 *  before paying for `JSON.parse` (a tool-heavy transcript is mostly tool results). */
const WORD_LINE = /"type":\s*"(?:user|assistant)"|"queued_command"/;

/**
 * The replay as a STEPPED fold (plan canli-veri-katmani C3): one row at a time, so the same code
 * serves a whole-text parse ({@link parseTranscriptHistoryEx}) and an incremental fold of a file
 * that keeps growing ({@link historyOfFile} in `transcript-history-file.ts`).
 *
 * A fold may keep only its newest `retain` items: older ones leave the window in batches, their
 * tool positions with them, and a `tool_result` for a call that already left is ignored (a call
 * that old is far outside any reply's cap).
 */
export interface HistoryFold {
  readonly sidechain: boolean;
  readonly retain: number;
  /** The window: items[i] is item number `base + i`. */
  items: ChatHistoryItem[];
  base: number;
  /** tool_use_id → absolute item number. */
  toolPos: Map<string, number>;
  /** Estimated characters the window holds (what bounds a pool of folds). */
  weight: number;
}

export function createHistoryFold(opts: { sidechain?: boolean; retain?: number } = {}): HistoryFold {
  return { sidechain: !!opts.sidechain, retain: opts.retain ?? Infinity, items: [], base: 0, toolPos: new Map(), weight: 0 };
}

function valueWeight(v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v === 'string') return v.length;
  try { return Math.min(JSON.stringify(v)?.length ?? 0, HISTORY_MAX_VALUE_CHARS + 16); } catch { return 0; }
}

function itemWeight(i: ChatHistoryItem): number {
  return 64 + (i.text?.length ?? 0) + valueWeight(i.input) + valueWeight(i.result);
}

function push(f: HistoryFold, item: ChatHistoryItem): void {
  f.items.push(item);
  f.weight += itemWeight(item);
  if (f.items.length >= f.retain * 2) {
    const drop = f.items.length - f.retain;
    for (let i = 0; i < drop; i++) f.weight -= itemWeight(f.items[i]);
    f.items.splice(0, drop);
    f.base += drop;
    for (const [id, pos] of f.toolPos) if (pos < f.base) f.toolPos.delete(id);
  }
}

function replace(f: HistoryFold, abs: number, item: ChatHistoryItem): void {
  const i = abs - f.base;
  f.weight += itemWeight(item) - itemWeight(f.items[i]);
  f.items[i] = item;
}

/** The newest `max` items of a fold (default {@link HISTORY_MAX_ITEMS}), as a new array, and
 *  whether older ones exist. */
export function historyItems(f: HistoryFold, opts: { max?: number } = {}): { items: ChatHistoryItem[]; truncated: boolean } {
  const max = opts.max ?? HISTORY_MAX_ITEMS;
  const total = f.base + f.items.length;
  return total > max ? { items: f.items.slice(-max), truncated: true } : { items: f.items.slice(), truncated: false };
}

function parseAll(raw: string, opts: TranscriptHistoryOptions): ChatHistoryItem[] {
  const wordsOnly = !!opts.kinds && opts.kinds.every((k) => k === 'user' || k === 'text');
  const f = createHistoryFold({ sidechain: opts.sidechain });
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    if (wordsOnly && !WORD_LINE.test(s)) continue;
    let obj: unknown;
    try { obj = JSON.parse(s); } catch { continue; }
    stepHistory(f, obj);
  }
  return f.items;
}

/** Fold one parsed transcript row into `f`. */
export function stepHistory(f: HistoryFold, row: unknown): void {
  if (!row || typeof row !== 'object') return;
  const obj = row as {
    type?: unknown; uuid?: unknown; isMeta?: unknown; isSynthetic?: unknown;
    isSidechain?: unknown; timestamp?: unknown; subtype?: unknown; isCompactSummary?: unknown;
    compactMetadata?: { trigger?: unknown; preTokens?: unknown; postTokens?: unknown };
    message?: { role?: unknown; content?: unknown };
  };

  // A SUB-AGENT's turn, not this conversation's. CLI 2.1.220 keeps sub-agent turns in a
  // separate `<uuid>/subagents/agent-<taskId>.jsonl` (verified across 15 real transcripts:
  // zero `isSidechain` entries in the main file, and every entry of a sampled subagent file
  // carries it), so this guards conversations written by an OLDER CLI that inlined them —
  // resuming one would replay every sub-agent Read/Bash into the parent transcript, the same
  // leak the live path had. `isSidechain` is the only discriminant confirmed present on real
  // sidechain entries, and the one this repo's usage accounting already trusts
  // (agent-terminal.ts's `isSidechain !== true`). Skipped when READING a sidechain file:
  // there the marker is on every entry and is not a foreign-turn signal at all.
  if (!f.sidechain && obj.isSidechain === true) return;
  // Where the row sits in time: how a reopened chat places a card no call names.
  const at = rowTime(obj.timestamp);
  const when = at != null ? { at } : {};

  // A compaction: the boundary row carries the token drop, the summary row right after it the
  // text (CLI 2.1.261). One item from the pair; a summary with no boundary before it still shows.
  if (obj.type === 'system' && obj.subtype === 'compact_boundary') {
    const m = obj.compactMetadata ?? {};
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    push(f, {
      kind: 'compact',
      ...(m.trigger === 'manual' || m.trigger === 'auto' ? { trigger: m.trigger } : {}),
      ...(num(m.preTokens) !== undefined ? { preTokens: num(m.preTokens) } : {}),
      ...(num(m.postTokens) !== undefined ? { postTokens: num(m.postTokens) } : {}),
      ...when,
    });
    return;
  }
  if (obj.type === 'user' && obj.isCompactSummary === true) {
    const content = obj.message?.content;
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n') : '';
    const last = f.items[f.items.length - 1];
    if (last?.kind === 'compact' && last.text === undefined) replace(f, f.base + f.items.length - 1, { ...last, text });
    else push(f, { kind: 'compact', text, ...when });
    return;
  }

  // A user frame written WHILE a turn ran (a steer: an owner message folded into the running
  // turn) is not a `user` entry: MEASURED on claude 2.1.304 (2026-10-21, one real steered
  // stream-json session), the CLI stores it as `attachment{type:'queued_command', prompt}`,
  // `prompt` a list of text blocks (a string for cross-session messages). Replayed as what the
  // owner typed, with the same `<`-wrapped-stub rule; an injected `[super events]` or
  // `[delegated-session event]` turn keeps its prefix, so the window routes it as before.
  const att = (obj as { attachment?: { type?: unknown; prompt?: unknown } }).attachment;
  if (obj.type === 'attachment' && att && att.type === 'queued_command') {
    const p = att.prompt;
    const blocks = typeof p === 'string' ? [p] : Array.isArray(p)
      ? p.map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
      : [];
    const text = blocks.map((t) => t.trim()).filter((t) => t && !t.startsWith('<')).join('\n').trim();
    const tgRef = Array.isArray(p) ? telegramRefOfBlocks(p) : null;
    const vt = Array.isArray(p) ? voiceTakeRefOfBlocks(p) : null;
    if (text) push(f, { kind: 'user', ...(typeof obj.uuid === 'string' ? { uuid: obj.uuid } : {}), text, ...when, ...(tgRef ? { source: 'telegram' as const, ref: tgRef } : {}), ...(vt ? { voiceTake: vt } : {}) });
    return;
  }

  if (obj.type === 'user') {
    if (obj.isMeta === true || obj.isSynthetic === true) return;
    const content = obj.message?.content;
    const uuid = typeof obj.uuid === 'string' ? obj.uuid : undefined;
    // tool_result backfill — the one part of a user entry that MUTATES an
    // already-pushed item, so it can't live in the shared text extractor. Runs
    // before the push below, exactly as it did when both were one loop.
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as { type?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown };
        if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
        const pos = f.toolPos.get(b.tool_use_id);
        if (pos !== undefined && pos >= f.base) {
          replace(f, pos, {
            ...f.items[pos - f.base],
            status: b.is_error === true ? 'error' : 'done',
            result: truncateValue(b.content),
            ...(at != null ? { endAt: at } : {}),
          });
        }
      }
    }
    const text = userPromptOf(obj);
    // The server's continue turn after a context handoff is the pane's internal note to the fresh
    // session, never a message of the owner's: the chat never draws it (owner 2026-12-11).
    if (text && isHandoffContinueText(text)) return;
    const tgRef = Array.isArray(content) ? telegramRefOfBlocks(content) : null;
    const vt = Array.isArray(content) ? voiceTakeRefOfBlocks(content) : null;
    if (text) push(f, { kind: 'user', uuid, text, ...when, ...(tgRef ? { source: 'telegram' as const, ref: tgRef } : {}), ...(vt ? { voiceTake: vt } : {}) });
    return;
  }

  if (obj.type === 'assistant') {
    const content = obj.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as { type?: unknown; text?: unknown; thinking?: unknown; id?: unknown; name?: unknown; input?: unknown };
      // A narration is words to him kept as `thinking` on disk (narration.ts): it replays as text.
      const narration = narrationText(b);
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        push(f, { kind: 'text', text: b.text, ...when });
      } else if (narration) {
        push(f, { kind: 'text', text: narration, ...when });
      } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
        push(f, { kind: 'thinking', text: b.thinking, ...when });
      } else if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        f.toolPos.set(b.id, f.base + f.items.length);
        push(f, { kind: 'tool', toolUseId: b.id, name: b.name, input: truncateValue(b.input), status: 'done', ...when });
      }
    }
    return;
  }
  // Every other entry type (system, summary, file-history-snapshot, …) — not transcript UI.
}

/**
 * A one-line label for a tool call, for surfaces that list what a session DID
 * rather than replaying it (the CLI's `automations session`, the dashboard's
 * run drill-in). Deliberately reads the handful of argument names this repo's
 * own tools use and falls back to the bare tool name — a label is a
 * convenience, never a parser, so an unrecognized tool degrades to its name
 * instead of dumping raw JSON at someone reading a terminal.
 */
export function toolCallLabel(item: ChatHistoryItem): string {
  const name = item.name ?? 'tool';
  const input = item.input;
  if (!input || typeof input !== 'object') return name;
  const rec = input as Record<string, unknown>;
  const detail =
    pickString(rec.command) ??
    pickString(rec.file_path) ??
    pickString(rec.path) ??
    pickString(rec.pattern) ??
    pickString(rec.query) ??
    pickString(rec.url) ??
    pickString(rec.description);
  if (!detail) return name;
  const oneLine = detail.replace(/\s+/g, ' ').trim();
  return `${name} ${oneLine.length > 88 ? `${oneLine.slice(0, 87)}…` : oneLine}`;
}

function pickString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
