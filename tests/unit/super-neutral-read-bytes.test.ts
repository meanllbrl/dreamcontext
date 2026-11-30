import { describe, expect, it } from 'vitest';
import { DEFAULT_READ_BYTES, renderNeutralRead } from '../../src/lib/super/transcript-tail.js';

// `super read` of a Gemini or Codex child keeps the same byte cap a Claude tail has: the leader's
// context never takes a whole child transcript in one read (end review r1, edge-cases Minor).
const line = (type: 'user' | 'assistant', text: string): string =>
  JSON.stringify({ type, message: { role: type, content: text } });

describe('renderNeutralRead byte cap', () => {
  it('renders the whole transcript when it is under the cap', () => {
    const jsonl = [line('user', 'first ask'), line('assistant', 'first answer')].join('\n');
    const out = renderNeutralRead(jsonl, { reply: false, bytes: 10_000 });
    expect(out.text).toContain('first ask');
    expect(out.text).toContain('first answer');
  });

  it('keeps only the end of a long transcript, dropping the cut first line', () => {
    const early = line('user', `EARLY ${'x'.repeat(5000)}`);
    const late = line('assistant', 'LATE answer');
    const out = renderNeutralRead([early, late].join('\n'), { reply: false, bytes: 200 });
    expect(out.text).toContain('LATE answer');
    expect(out.text).not.toContain('EARLY');
    expect(out.text.length).toBeLessThan(400);
  });

  it('says so when the newest single entry is larger than the cap', () => {
    const huge = line('assistant', `HUGE ${'z'.repeat(5000)}`);
    const out = renderNeutralRead([line('user', 'ask'), huge].join('\n'), { reply: false, bytes: 300 });
    expect(out.text).toContain('larger than the 300-byte read limit');
  });

  it('defaults to DEFAULT_READ_BYTES without a bytes value', () => {
    const big = Array.from({ length: 2000 }, (_, i) => line('assistant', `turn ${i} ${'y'.repeat(100)}`)).join('\n');
    expect(Buffer.byteLength(big)).toBeGreaterThan(DEFAULT_READ_BYTES);
    const out = renderNeutralRead(big, { reply: false });
    expect(out.text).toContain('turn 1999');
    expect(out.text).not.toContain('turn 0 ');
  });
});
