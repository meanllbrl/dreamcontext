/**
 * Plan openrouter-modeller, sleep on OpenRouter: a sleep eval round records the tokens its agent
 * read, from Claude's `-p` document and from `t3-run`'s alike, so two models compare on reading load
 * as well as on accuracy and cost.
 */
import { describe, expect, it } from 'vitest';
import { rolloutTokens, tokensOf } from '../../src/lib/sleep-eval/runner';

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

describe('rolloutTokens (a Codex round: its stdout is the turn text, the usage is in its rollout)', () => {
  const tc = (input: number, cached: number, output: number) => JSON.stringify({
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } },
  });

  it('the last cumulative total: input already holds the cached part, read once', () => {
    const raw = [JSON.stringify({ type: 'session_meta', payload: { model_provider: 'openrouter' } }), tc(1000, 800, 10), tc(18_075_641, 17_560_832, 60_980), ''].join('\n');
    expect(rolloutTokens(raw)).toEqual({ read: 18_075_641, out: 60_980 });
  });

  it('a rollout with no token_count, or a torn line: unknown, never zero', () => {
    expect(rolloutTokens(JSON.stringify({ type: 'session_meta', payload: {} }))).toEqual({ read: null, out: null });
    expect(rolloutTokens('{"payload":{"type":"token_count"')).toEqual({ read: null, out: null });
  });
});
