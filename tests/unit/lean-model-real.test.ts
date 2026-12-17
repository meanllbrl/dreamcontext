/**
 * AC1 (plan anlamca-arama-geri): on the transformers version real installs resolve (pinned 4.3.2), the e5
 * tokenizer still works after the trie is compacted. On 4.3.x the compact trie's `common_prefix_search`
 * is called with (chars, start), and the 30 Nov compaction answered only (text): every query and passage
 * embed threw inside the tokenizer and memory silently ran on keywords for two weeks.
 *
 * Runs on the real tokenizer files when this machine has the model (skipped elsewhere: no download).
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compactUnigramTrie } from '../../src/lib/embeddings/lean-model.js';

// The developer's real home: the run itself has an empty one (tests/setup/run-tmp.ts).
const REAL_HOME = process.env.DREAMCONTEXT_TEST_REAL_HOME ?? homedir();

const MODEL = 'Xenova/multilingual-e5-small';
const cacheDir = join(REAL_HOME, '.dreamcontext', 'models');
const have = existsSync(join(cacheDir, MODEL, 'tokenizer.json'));

describe.skipIf(!have)('the e5 tokenizer after trie compaction (real model files)', () => {
  it('runs on transformers 4.3.2 and tokenizes exactly as the uncompacted tokenizer', async () => {
    const tf = await import('@huggingface/transformers');
    const { createRequire } = await import('node:module');
    const version = (createRequire(import.meta.url)('../../node_modules/@huggingface/transformers/package.json') as { version: string }).version;
    expect(version).toBe('4.3.2');
    tf.env.cacheDir = cacheDir;
    tf.env.allowRemoteModels = false;
    const plain = await tf.AutoTokenizer.from_pretrained(MODEL);
    const lean = await tf.AutoTokenizer.from_pretrained(MODEL);
    expect(compactUnigramTrie(lean)).toBe(true);
    const texts = [
      'query: Toplantıyı yarın sabaha erteledik, çünkü özet hazır değildi.',
      'passage: We moved the meeting to tomorrow morning; the summary was not ready.',
      'query: şğüöçı İŞĞÜÖÇ 🙂 e5 tokenizer 4.3',
    ];
    for (const t of texts) {
      const a = plain(t) as { input_ids: { data: BigInt64Array } };
      const b = lean(t) as { input_ids: { data: BigInt64Array } };
      expect(Array.from(b.input_ids.data)).toEqual(Array.from(a.input_ids.data));
      expect(b.input_ids.data.length).toBeGreaterThan(3);
    }
  }, 60_000);
});
