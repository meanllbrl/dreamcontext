/**
 * A delivered record's chain (plan hafiza-yeni-yon D17): printed newest first, one line per link, each link
 * capped on its own and the chain bounded; a hit without a chain prints exactly as before. Fictional data.
 */
import { describe, expect, it } from 'vitest';
import { CHAIN_LINK_MAX_CHARS, CHAIN_MAX_LINKS, chainBlock, renderJudgedBlock } from '../../src/lib/recall-render.js';
import type { JudgedHit } from '../../src/lib/recall-judged.js';

function hit(o: { chain?: string[]; text?: string } = {}): JudgedHit {
  const text = o.text ?? 'Retry limit: 8 attempts';
  return {
    key: 'knowledge/record#r-1',
    level: 2,
    reason: 'the turn asks why the limit changed',
    section: { heading: '', text },
    doc: {
      type: 'knowledge', path: '/v/_dream_context/core/records.jsonl', relPath: 'core/records.jsonl', slug: 'record#r-1',
      title: 'Retry limit', description: '', tags: [], bodyChars: 24, section: { heading: '', text },
      ...(o.chain ? { chain: o.chain } : {}),
    },
  };
}

describe('renderJudgedBlock with a chain', () => {
  it('prints each link on its own line, newest first, in place of the passage', () => {
    const chain = [
      'now: Retry limit: 8 attempts (since 2026-12-10)',
      'before: Retry limit: 5 attempts (dropped: the provider allows more) [2026-11-20]',
      'before: Retry limit: 3 attempts (dropped: too many failed charges) [2026-11-01]',
    ];
    const lines = renderJudgedBlock([hit({ chain, text: chain.join('\n') })], 'Haiku · keyword search');
    expect(lines).toEqual([
      '',
      '— Memory recall (Haiku · keyword search, top 1) —',
      '  [knowledge · must] core/records.jsonl  (24 chars)',
      '    Why: the turn asks why the limit changed',
      ...chain.map((l) => `    > ${l}`),
    ]);
    expect(lines.every((l) => !l.includes('\n'))).toBe(true);
  });

  it('caps each link on its own and bounds the chain', () => {
    const long = Array.from({ length: CHAIN_MAX_LINKS + 4 }, (_, i) => `before: value ${i} ${'x'.repeat(400)}`);
    const block = chainBlock(long);
    expect(block).toHaveLength(CHAIN_MAX_LINKS + 1);
    for (const l of block.slice(0, CHAIN_MAX_LINKS)) expect(l.length).toBeLessThanOrEqual('    > '.length + CHAIN_LINK_MAX_CHARS);
    expect(block[0]!.startsWith('    > before: value 0 ')).toBe(true);
    expect(block.at(-1)).toBe('    > … 4 older values');
    expect(chainBlock(long.slice(0, CHAIN_MAX_LINKS + 1)).at(-1)).toBe('    > … 1 older value');
  });

  it('a hit without a chain prints byte for byte as before', () => {
    const text = 'Retry limit: 8 attempts. '.repeat(12);
    const lines = renderJudgedBlock([hit({ text })], 'Haiku');
    expect(lines.at(-1)).toBe(`    > ${text.slice(0, 200)}…`);
    expect(renderJudgedBlock([hit({ text, chain: [] })], 'Haiku')).toEqual(lines);
  });
});
