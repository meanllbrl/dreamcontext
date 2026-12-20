import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Federated recall runs BM25 over peer corpora and imports no dense or cloud module. */
describe('federated recall', () => {
  it('imports nothing from the embeddings layer', () => {
    const src = readFileSync(join(__dirname, '../../src/lib/federation-recall.ts'), 'utf-8');
    expect(src).not.toMatch(/embeddings\//);
    expect(src).not.toMatch(/openrouter|hybridSearch|egress|recall-cloud/i);
  });
});
