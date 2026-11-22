import { describe, it, expect } from 'vitest';

import { MODEL_HEAD_WORDS, modelHead } from '../../src/lib/embeddings/embedder.js';

// The tokenizer reads a whole text before the model keeps its first 512 tokens; a 40 KB chunk took
// 44 s. modelHead hands the model only what it can see: a prefix ending at a word, long enough to
// fill the window (every word is at least one token), and never touches a normal-sized chunk.

const words = (n: number, sep = ' '): string => Array.from({ length: n }, (_, i) => `w${i}`).join(sep);

describe('modelHead', () => {
  it('leaves a text of up to MODEL_HEAD_WORDS words unchanged, whitespace and all', () => {
    for (const t of ['', '  ', 'one', `${words(380)}\n\n`, words(MODEL_HEAD_WORDS, '\n')]) expect(modelHead(t)).toBe(t);
  });

  it('cuts a longer text right after its MODEL_HEAD_WORDS-th word, as a prefix', () => {
    const t = `Title\n${words(5000, ' \n ')}`;
    const h = modelHead(t);
    expect(t.startsWith(h)).toBe(true);
    expect(h.match(/\S+/g)!.length).toBe(MODEL_HEAD_WORDS);
    expect(h.endsWith(`w${MODEL_HEAD_WORDS - 2}`)).toBe(true);
    expect(MODEL_HEAD_WORDS).toBeGreaterThan(512);
  });

  it('keeps Turkish words whole', () => {
    const t = Array.from({ length: 700 }, () => 'çalışığüöşİ').join(' ');
    const h = modelHead(t);
    expect(h.split(' ').every((w) => w === 'çalışığüöşİ')).toBe(true);
  });
});
