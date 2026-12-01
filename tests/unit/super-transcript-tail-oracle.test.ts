/**
 * Plan canli-veri-katmani C7: the single-scan, pre-filtered `readLastReply` answers exactly what
 * the old one did (its copy below is the oracle), on every shape a child's transcript takes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLastReply, type LastReply } from '../../src/lib/super/transcript-tail.js';

const LEGACY_CHUNK = 256 * 1024;

// ── The implementation before C7, verbatim but for its names. ──
/** The text blocks of one assistant line, when it is a main-thread assistant line. */
function legacyReplyBlocks(line: string): { id: string | null; text: string; at: string | null; banner?: true } | null {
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


async function legacyReadLastReply(path: string, maxScan: number = 64 * 1024 * 1024): Promise<LastReply> {
  const fh = await fsp.open(path, 'r');
  try {
    const { size } = await fh.stat();
    let pos = size;
    let carry: Buffer = Buffer.alloc(0);
    const parts: string[] = [];
    let id: string | null = null;
    let at: string | null = null;
    let found = false;
    let stopped = false;
    // Returns true when the reply is complete (an older line belongs to another message).
    const take = (line: string): boolean => {
      if (!line.trim()) return false;
      const r = legacyReplyBlocks(line);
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
    while (pos > 0 && size - pos < maxScan) {
      const len = Math.min(LEGACY_CHUNK, pos);
      pos -= len;
      const buf = Buffer.alloc(len);
      let read = 0;
      while (read < len) {
        const { bytesRead } = await fh.read(buf, read, len - read, pos + read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      carry = Buffer.concat([buf.subarray(0, read), carry]);
      // Every complete line in the window, newest first; the first (maybe partial) stays.
      let end = carry.length;
      for (let i = carry.length - 1; i >= 0; i--) {
        if (carry[i] !== 0x0a) continue;
        if (take(carry.subarray(i + 1, end).toString('utf-8'))) return { text: parts.join('\n\n'), at, size, scanned: size - pos, ...(stopped ? { stoppedBy: 'banner' as const } : {}) };
        end = i;
      }
      carry = carry.subarray(0, end);
    }
    // The file's first line has no newline before it.
    if (pos === 0 && carry.length) take(carry.toString('utf-8'));
    return { text: parts.join('\n\n'), at, size, scanned: size - pos, ...(stopped ? { stoppedBy: 'banner' as const } : {}) };
  } finally {
    await fh.close();
  }
}

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'super-tail-oracle-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const L = (o: unknown): string => `${JSON.stringify(o)}\n`;
const reply = (id: string | null, text: string, over: Record<string, unknown> = {}): string =>
  L({ type: 'assistant', timestamp: '2026-11-29T10:00:00Z', ...over, message: { ...(id ? { id } : {}), content: [{ type: 'text', text }] } });
const toolOut = (n: number): string => L({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ç'.repeat(n) }] } });

const cases: Record<string, string> = {
  empty: '',
  'one reply, no newline at the end': reply('m1', 'only').trimEnd(),
  'reply then a huge tool line': reply('m1', 'önce') + toolOut(3 * 1024 * 1024),
  'two blocks of one message': reply('m1', 'a') + reply('m1', 'b') + toolOut(10),
  'a sidechain line after the reply': reply('m1', 'main') + L({ type: 'assistant', isSidechain: true, message: { id: 's', content: [{ type: 'text', text: 'side' }] } }),
  'a banner after the reply': reply('m1', 'did it') + L({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'limit' }] } }),
  'no id': reply(null, 'idless') + toolOut(100),
  'blank lines and junk': reply('m1', 'x') + '\n   \n\u00a0\nnot json\n' + L({ type: 'user', message: { content: 'the word "assistant" in a user line' } }),
  'spaced json': '{"type": "assistant", "message": {"id": "m9", "content": [{"type": "text", "text": "spaced"}]}}\n',
  'string content': L({ type: 'assistant', message: { id: 'm2', content: 'plain string reply' } }),
  'a reply past a chunk boundary in a multibyte line': toolOut(LEGACY_CHUNK - 7) + reply('m3', 'ğüş'.repeat(LEGACY_CHUNK)) + toolOut(LEGACY_CHUNK * 2 + 3),
  'only tool output': toolOut(LEGACY_CHUNK * 3),
};

describe('readLastReply == the legacy implementation', () => {
  for (const [name, body] of Object.entries(cases)) {
    it(name, async () => {
      const p = join(dir, `${name.replace(/[^a-z]+/gi, '-')}.jsonl`);
      writeFileSync(p, body);
      const strip = (r: LastReply) => { const { scanned: _s, ...rest } = r; return rest; };
      expect(strip(await readLastReply(p))).toEqual(strip(await legacyReadLastReply(p)));
      // A small scan bound too: where both give up must agree.
      expect(strip(await readLastReply(p, 300 * 1024))).toEqual(strip(await legacyReadLastReply(p, 300 * 1024)));
    });
  }
});
