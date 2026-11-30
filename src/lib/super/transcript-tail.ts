import { promises as fsp } from 'node:fs';
import { MAX_READ_BYTES } from './types.js';

/**
 * `super read` — the END of a child's transcript, bounded (plan-r7 D10).
 *
 * A transcript can be tens of megabytes. This opens the file, reads at most
 * {@link MAX_READ_BYTES} from its end with one positioned read, and renders the whole lines in
 * that window as short "Owner:/Claude:/[tool]" lines. Never the whole file, never `foldJsonl`
 * (a first fold reads everything). The caller fences the result: it is the child's text.
 */

export const DEFAULT_READ_BYTES = 64 * 1024;
const LINE_CAP = 2000;

export interface TailRead {
  /** The bytes actually read (≤ the bound). */
  bytesRead: number;
  /** The file's size when read. */
  size: number;
  /** True when the window starts after the file's beginning (its first line was cut). */
  truncated: boolean;
  text: string;
}

/** Read at most `maxBytes` (clamped to {@link MAX_READ_BYTES}) from the end of `path`. */
export async function readTail(path: string, maxBytes: number = DEFAULT_READ_BYTES): Promise<TailRead> {
  const want = Math.max(1, Math.min(MAX_READ_BYTES, Math.floor(Number.isFinite(maxBytes) ? maxBytes : DEFAULT_READ_BYTES)));
  const fh = await fsp.open(path, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - want);
    const len = size - start;
    const buf = Buffer.alloc(len);
    let read = 0;
    while (read < len) {
      const { bytesRead } = await fh.read(buf, read, len - read, start + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { bytesRead: read, size, truncated: start > 0, text: buf.subarray(0, read).toString('utf-8') };
  } finally {
    await fh.close();
  }
}

const clip = (s: string) => (s.length > LINE_CAP ? `${s.slice(0, LINE_CAP)}…` : s);

/** The readable lines of a JSONL window: dialogue and tool calls, nothing else. */
export function renderTail(t: Pick<TailRead, 'text' | 'truncated'>): string {
  const lines = t.text.split('\n');
  if (t.truncated) lines.shift();
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (obj.type !== 'user' && obj.type !== 'assistant') continue;
    if (obj.isSidechain === true) continue;
    const msg = obj.message as { content?: unknown } | undefined;
    const who = obj.type === 'user' ? 'Owner' : 'Claude';
    if (typeof msg?.content === 'string') {
      if (msg.content.trim()) out.push(`${who}: ${clip(msg.content.trim())}`);
      continue;
    }
    if (!Array.isArray(msg?.content)) continue;
    for (const b of msg.content as Array<Record<string, unknown>>) {
      if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        // A server-written block (`<super-agent-note>`, `<live-context>`) is not the owner's.
        if (obj.type === 'user' && b.text.startsWith('<')) continue;
        out.push(`${who}: ${clip(b.text.trim())}`);
      } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
        out.push(`[tool: ${b.name.slice(0, 80)}]`);
      }
    }
  }
  return out.join('\n');
}

/** How far back `readLastReply` walks before it gives up (a reply is near the end). */
export const MAX_REPLY_SCAN_BYTES = 64 * 1024 * 1024;
const REPLY_CHUNK = 256 * 1024;

export interface LastReply {
  /** The reply's whole text, its text blocks in order; '' when none was found. */
  text: string;
  /** Its `timestamp`, when the transcript stamped one. */
  at: string | null;
  size: number;
  /** How many bytes from the end were read to find it. */
  scanned: number;
  /** A usage-limit or API-error banner came AFTER the reply: the child stopped there. */
  stoppedBy?: 'banner';
}

/** The text blocks of one assistant line, when it is a main-thread assistant line. */
function replyBlocks(line: string): { id: string | null; text: string; at: string | null; banner?: true } | null {
  let obj: Record<string, unknown>;
  try { obj = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  if (obj.type !== 'assistant' || obj.isSidechain === true) return null;
  // A usage-limit or API-error banner is the CLI's, not the child's reply (end review): skipped,
  // but reported as `stoppedBy` so the reply before it does not read as the child's latest word.
  if (obj.isApiErrorMessage === true || (obj.message as { model?: unknown } | undefined)?.model === '<synthetic>') {
    return { id: null, text: '', at: null, banner: true };
  }
  const msg = obj.message as { id?: unknown; content?: unknown } | undefined;
  const id = typeof msg?.id === 'string' ? msg.id : null;
  const at = typeof obj.timestamp === 'string' ? obj.timestamp : null;
  if (typeof msg?.content === 'string') return { id, text: msg.content.trim(), at };
  if (!Array.isArray(msg?.content)) return { id, text: '', at };
  const text = (msg.content as Array<Record<string, unknown>>)
    .filter((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
    .map((b) => (b.text as string).trim())
    .join('\n\n');
  return { id, text, at };
}

/**
 * `super read`'s default: the child's LAST assistant reply, whole (field 2026-10-21: a 64 KB tail
 * of a 16 MB transcript ended in tool output and read as nothing; long replies were cut).
 *
 * Walks the file BACKWARD in chunks (never the whole file at once), skipping tool calls, tool
 * results and sub-agent lines, to the newest assistant line with text; the lines of that same
 * message (one per content block, same `message.id`) are joined in order. Bounded by
 * {@link MAX_REPLY_SCAN_BYTES}.
 */
export async function readLastReply(path: string, maxScan: number = MAX_REPLY_SCAN_BYTES): Promise<LastReply> {
  const fh = await fsp.open(path, 'r');
  try {
    const { size } = await fh.stat();
    let pos = size;
    // The newest, still unterminated part of the line being walked, in file order. Every piece is
    // newer than the chunk being scanned, and none holds a newline: a chunk is scanned once
    // (plan canli-veri-katmani C7; a 30 MB tool-result line was re-scanned and re-copied per chunk).
    let pending: Buffer[] = [];
    const parts: string[] = [];
    let id: string | null = null;
    let at: string | null = null;
    let found = false;
    let stopped = false;
    // Returns true when the reply is complete (an older line belongs to another message).
    const take = (line: Buffer): boolean => {
      if (isBlank(line)) return false;
      // Only an assistant row can be a reply, and its top-level `"type":"assistant"` always shows in
      // the raw line (inside a JSON string a quote is escaped): no JSON.parse for anything else.
      const r = mayBeAssistant(line) ? replyBlocks(line.toString('utf-8')) : null;
      if (!found) {
        if (r?.banner) stopped = true;
        if (!r || !r.text) return false;
        found = true; id = r.id; at = r.at; parts.unshift(r.text);
        return id === null;
      }
      if (!r || id === null || r.id !== id) return true;
      if (r.text) parts.unshift(r.text);
      at = at ?? r.at;
      return false;
    };
    const done = (): LastReply => ({ text: parts.join('\n\n'), at, size, scanned: size - pos, ...(stopped ? { stoppedBy: 'banner' as const } : {}) });
    while (pos > 0 && size - pos < maxScan) {
      const len = Math.min(REPLY_CHUNK, pos);
      pos -= len;
      const buf = Buffer.alloc(len);
      let read = 0;
      while (read < len) {
        const { bytesRead } = await fh.read(buf, read, len - read, pos + read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      // Every complete line in the window, newest first; the first (maybe partial) stays pending.
      let end = read;
      for (let i = read - 1; i >= 0; i--) {
        if (buf[i] !== 0x0a) continue;
        const line = pending.length ? Buffer.concat([buf.subarray(i + 1, end), ...pending]) : buf.subarray(i + 1, end);
        pending = [];
        if (take(line)) return done();
        end = i;
      }
      if (end > 0) pending.unshift(buf.subarray(0, end));
    }
    // The file's first line has no newline before it.
    if (pos === 0 && pending.length) take(Buffer.concat(pending));
    return done();
  } finally {
    await fh.close();
  }
}

/**
 * Did the child's last turn END with a reply? The newest main-thread dialogue line of the
 * transcript (user or assistant; sub-agent, system, attachment and queue lines skipped) is an
 * assistant line that stopped on `end_turn` and is no usage-limit or API-error banner. Returns
 * its `timestamp` (epoch ms, NaN when unstamped), or null: a tool call or result, an owner line,
 * a banner, an unreadable file or a tail with no dialogue in it. Reads the bounded tail only.
 *
 * Used at the app's start (field 2026-11-29): a child whose turn ended just before the app went
 * down is finished, never a job to continue.
 */
export async function turnEndedInTranscript(path: string | null): Promise<number | null> {
  if (!path) return null;
  let tail: TailRead;
  try { tail = await readTail(path, MAX_READ_BYTES); } catch { return null; }
  const lines = tail.text.split('\n');
  // The window's first line may be cut (truncated): never read it.
  for (let i = lines.length - 1; i >= (tail.truncated ? 1 : 0); i--) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (obj.isSidechain === true || (obj.type !== 'user' && obj.type !== 'assistant')) continue;
    if (obj.type === 'user') return null;
    const msg = obj.message as { model?: unknown; stop_reason?: unknown } | undefined;
    if (obj.isApiErrorMessage === true || msg?.model === '<synthetic>') return null;
    if (msg?.stop_reason !== 'end_turn') return null;
    return typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : Number.NaN;
  }
  return null;
}

const ASSISTANT = Buffer.from('"assistant"');
const TYPE_ASSISTANT = /"type"\s*:\s*"assistant"/;

function mayBeAssistant(line: Buffer): boolean {
  if (line.indexOf(ASSISTANT) === -1) return false;
  return TYPE_ASSISTANT.test(line.toString('utf-8'));
}

/** `line.toString().trim() === ''`, without decoding a long line. */
function isBlank(line: Buffer): boolean {
  for (let i = 0; i < line.length; i++) {
    const b = line[i];
    if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a || b === 0x0b || b === 0x0c) continue;
    // A non-ASCII byte may be Unicode white space: decide the way trim() does.
    return b >= 0x80 ? line.toString('utf-8').trim() === '' : false;
  }
  return true;
}

/**
 * `super read` of a child whose transcript is not a Claude file (a Gemini or Codex child, plan
 * gemini-esitlik D15): the neutral reader's JSONL (core/history.ts `readSession`, which checks the
 * id, the path and the project before it reads, and redacts), rendered the way a Claude tail is.
 * `reply`: the newest main-thread assistant reply, whole; else the dialogue lines of the end, from
 * the last `bytes` of the transcript (DEFAULT_READ_BYTES unless given), like a Claude tail.
 */
export function renderNeutralRead(jsonl: string, o: { reply: boolean; bytes?: number }): { text: string; reply: boolean; stoppedBy?: 'banner' } {
  if (o.reply) {
    const lines = jsonl.split('\n');
    let stopped = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!;
      if (!line.trim()) continue;
      const r = replyBlocks(line);
      if (!r) continue;
      if (r.banner) { stopped = true; continue; }
      if (r.text) return { text: r.text, reply: true, ...(stopped ? { stoppedBy: 'banner' as const } : {}) };
    }
  }
  const cap = o.bytes && o.bytes > 0 ? o.bytes : DEFAULT_READ_BYTES;
  const buf = Buffer.from(jsonl, 'utf8');
  if (buf.length <= cap) return { text: renderTail({ text: jsonl, truncated: false }), reply: false };
  const text = renderTail({ text: buf.subarray(buf.length - cap).toString('utf8'), truncated: true });
  // One entry larger than the cap leaves nothing whole to render: say so instead of an empty read.
  return { text: text || `(the newest transcript entry is larger than the ${cap}-byte read limit; read with a larger --bytes)`, reply: false };
}
