/**
 * Plan canli-veri-katmani C3: the folded history of a growing transcript equals a full parse of
 * the bytes folded so far, at every append step (historyOfFile == parseTranscriptHistoryEx).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { historyOfFile, resetHistoryFoldsForTests, RETAIN_ITEMS } from '../../src/lib/transcript-history-file.js';
import { parseTranscriptHistoryEx, HISTORY_MAX_ITEMS, createHistoryFold, stepHistory, historyItems } from '../../src/lib/transcript-history.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-history-fold-'));
  file = join(dir, 's.jsonl');
  resetHistoryFoldsForTests();
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const L = (o: unknown): string => `${JSON.stringify(o)}\n`;
const ts = (n: number): string => new Date(Date.UTC(2026, 10, 29, 0, 0, n)).toISOString();

const user = (n: number, text: string): string => L({ type: 'user', uuid: `u${n}`, timestamp: ts(n), message: { role: 'user', content: text } });
const say = (n: number, text: string): string => L({ type: 'assistant', timestamp: ts(n), message: { content: [{ type: 'text', text }] } });
const think = (n: number, text: string): string => L({ type: 'assistant', timestamp: ts(n), message: { content: [{ type: 'thinking', thinking: text }] } });
const tool = (n: number, id: string): string => L({ type: 'assistant', timestamp: ts(n), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `echo ${n}` } }] } });
const result = (n: number, id: string, err = false): string => L({ type: 'user', timestamp: ts(n), message: { content: [{ type: 'tool_result', tool_use_id: id, content: `out ${n}`, is_error: err }] } });
const compact = (n: number): string => L({ type: 'system', subtype: 'compact_boundary', timestamp: ts(n), compactMetadata: { trigger: 'auto', preTokens: 1000, postTokens: 100 } })
  + L({ type: 'user', isCompactSummary: true, timestamp: ts(n), message: { content: 'özet' } });
const queued = (n: number, text: string): string => L({ type: 'attachment', uuid: `q${n}`, timestamp: ts(n), attachment: { type: 'queued_command', prompt: [{ type: 'text', text }] } });
const sidechain = (n: number): string => L({ type: 'assistant', isSidechain: true, timestamp: ts(n), message: { content: [{ type: 'text', text: 'side' }] } });

/** What a full parse of the file's complete lines returns. */
function fullParse(p: string, opts: { sidechain?: boolean } = {}): { items: unknown[]; truncated: boolean } {
  const raw = readFileSync(p, 'utf-8');
  const complete = raw.slice(0, raw.lastIndexOf('\n') + 1);
  return parseTranscriptHistoryEx(complete, opts);
}

async function expectEqual(p: string, opts: { sidechain?: boolean } = {}): Promise<string> {
  const h = await historyOfFile(p, opts);
  const want = fullParse(p, opts);
  expect(h.items).toEqual(want.items);
  expect(h.truncated).toBe(want.truncated);
  return h.rev;
}

describe('historyOfFile', () => {
  it('equals a full parse at every append step, every row kind', async () => {
    const steps = [
      user(1, 'merhaba, şöyle yap'),
      think(2, 'düşünüyorum'),
      tool(3, 't1'),
      say(4, 'çalıştırıyorum'),
      result(5, 't1'),
      tool(6, 't2') + result(7, 't2', true),
      compact(8),
      queued(9, 'araya giren mesaj'),
      sidechain(10),
      L({ type: 'file-history-snapshot' }) + 'not json\n\n',
      say(11, 'bitti ✅'),
    ];
    writeFileSync(file, '');
    let last = await expectEqual(file);
    for (const s of steps) {
      appendFileSync(file, s);
      const rev = await expectEqual(file);
      expect(rev).not.toBe(last);
      last = rev;
    }
    // Nothing appended: the same rev.
    expect((await historyOfFile(file)).rev).toBe(last);
  });

  it('a line with no newline yet shows one poll later', async () => {
    writeFileSync(file, user(1, 'a'));
    const half = say(2, 'yarım');
    appendFileSync(file, half.slice(0, 10));
    const r1 = await historyOfFile(file);
    expect(r1.items).toHaveLength(1);
    appendFileSync(file, half.slice(10));
    const r2 = await historyOfFile(file);
    expect(r2.items).toHaveLength(2);
    expect(r2.rev).not.toBe(r1.rev);
  });

  it('reads a sidechain file with its markers kept', async () => {
    writeFileSync(file, sidechain(1) + sidechain(2));
    await expectEqual(file, { sidechain: true });
    expect((await historyOfFile(file, { sidechain: true })).items).toHaveLength(2);
    expect((await historyOfFile(file)).items).toHaveLength(0);
  });

  it('keeps the newest window past RETAIN_ITEMS and still equals a full parse', async () => {
    let body = '';
    // A tool call early on whose result arrives after it left the window.
    body += tool(0, 'old');
    for (let i = 1; i <= RETAIN_ITEMS * 2 + 50; i++) body += say(i, `satır ${i}`);
    writeFileSync(file, body);
    await expectEqual(file);
    appendFileSync(file, result(5000, 'old') + tool(5001, 'new') + result(5002, 'new'));
    await expectEqual(file);
    const h = await historyOfFile(file);
    expect(h.truncated).toBe(true);
    expect(h.items).toHaveLength(HISTORY_MAX_ITEMS);
  });

  it('a multibyte character cut by the 1 MB chunk boundary decodes whole', async () => {
    const big = 'ğüşİÖç'.repeat(200_000); // ~2.4 MB of two-byte characters
    writeFileSync(file, user(1, 'önce') + say(2, big) + say(3, 'sonra'));
    await expectEqual(file);
    expect((await historyOfFile(file)).items[1]).toMatchObject({ text: big });
  });

  it('a rewritten file gets a new rev and the new content', async () => {
    writeFileSync(file, user(1, 'a') + say(2, 'b'));
    const r1 = await historyOfFile(file);
    const other = join(dir, 'new.jsonl');
    writeFileSync(other, user(1, 'yeni'));
    renameSync(other, file);
    const r2 = await historyOfFile(file);
    expect(r2.rev).not.toBe(r1.rev);
    await expectEqual(file);
  });

  it('tail mode equals the teammate tail read: the fragment before the first newline is dropped', async () => {
    let body = '';
    for (let i = 1; i <= 40; i++) body += say(i, `metin ${i}`);
    writeFileSync(file, body);
    const tailBytes = 1500;
    const raw = readFileSync(file, 'utf-8');
    const buf = Buffer.from(raw, 'utf-8');
    let tail = buf.subarray(buf.length - tailBytes).toString('utf-8');
    tail = tail.slice(tail.indexOf('\n') + 1);
    const h = await historyOfFile(file, { tailBytes });
    expect(h.items).toEqual(parseTranscriptHistoryEx(tail).items);
    // Growth adds lines; the window does not slide.
    appendFileSync(file, say(41, 'yeni'));
    const h2 = await historyOfFile(file, { tailBytes });
    expect(h2.items).toEqual(parseTranscriptHistoryEx(tail + say(41, 'yeni')).items);
  });
});

describe('stepped fold', () => {
  it('a retained fold drops tool positions with the items they point at', () => {
    const f = createHistoryFold({ retain: 3 });
    stepHistory(f, JSON.parse(tool(0, 'x')));
    for (let i = 1; i <= 6; i++) stepHistory(f, JSON.parse(say(i, `s${i}`)));
    expect(f.toolPos.has('x')).toBe(false);
    stepHistory(f, JSON.parse(result(9, 'x')));
    expect(historyItems(f, { max: 3 }).items.map((i) => i.text)).toEqual(['s4', 's5', 's6']);
  });
});
