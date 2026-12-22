import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * /api/recall (the per-keystroke dashboard search) is a keyword search over this vault: it never
 * resolves a recall tier and reaches no network.
 */
describe('the dashboard search path', () => {
  it('the search route source never resolves a tier and ranks by BM25', () => {
    // The same file holds POST /api/recall/prompt, which checks the hook's tier on purpose (servedTier).
    // The guard is on the per-keystroke GET handler and what it calls.
    const file = readFileSync(join(__dirname, '../../src/server/routes/recall.ts'), 'utf-8');
    const start = file.indexOf('export async function handleRecallGet(');
    const end = file.indexOf('\nexport ', start + 1);
    expect(start).toBeGreaterThan(-1);
    const src = file.slice(start, end);
    const corpusHelper = file.slice(file.indexOf('function corpusFor('), file.indexOf('\n}\n', file.indexOf('function corpusFor(')));
    for (const part of [src, corpusHelper]) expect(part).not.toMatch(/resolvePromptTier|readVaultTier|servedTier|fetch\(/);
    expect(src).toMatch(/bm25Search\(query, corpusFor\(contextRoot, types, minLevel\), topK\)/);
    expect(file).not.toMatch(/embeddings\/(hybrid|openrouter|egress|vector-store)/);
  });
});
