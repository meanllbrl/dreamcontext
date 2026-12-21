/**
 * Plan openrouter-modeller, sleep on OpenRouter: a sleep eval round records the tokens its agent
 * read, from Claude's `-p` document and from `t3-run`'s alike, so two models compare on reading load
 * as well as on accuracy and cost.
 */
import { describe, expect, it } from 'vitest';
import { tokensOf } from '../../src/lib/sleep-eval/runner';

describe('tokensOf', () => {
  it('Claude: input + cache read + cache write are read; output is written', () => {
    const doc = JSON.stringify({ type: 'result', usage: { input_tokens: 1200, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 9000, output_tokens: 3100 } });
    expect(tokensOf(doc)).toEqual({ read: 90_200, out: 3100 });
  });

  it('t3-run (Codex, an OpenRouter model): its input already holds the cached part (read once, r1 edge-cases), after log lines', () => {
    const doc = `starting codex\n${JSON.stringify({ type: 'result', dc_tool: 'codex', total_cost_usd: 0.04, usage: { input_tokens: 50_000, cache_read_input_tokens: 20_000, output_tokens: 900 } })}`;
    expect(tokensOf(doc)).toEqual({ read: 50_000, out: 900 });
  });

  it('no document or no usage: unknown, never zero', () => {
    expect(tokensOf('')).toEqual({ read: null, out: null });
    expect(tokensOf(JSON.stringify({ type: 'result' }))).toEqual({ read: null, out: null });
  });
});
