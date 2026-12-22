/**
 * The one model-id shape rule (plan openrouter-modeller D1, C6): a provider id and an OpenRouter
 * id pass, nothing that could read as a shell word or a path does, and the two shapes never overlap.
 */
import { describe, expect, it } from 'vitest';
import { asOpenRouterId, isModelId, isOpenRouterId, isProviderModelId, modelIdOrEmpty, toolForModelId } from '../../src/lib/model-id.js';
import { sanitizeModel } from '../../src/lib/claude-args.js';

const OR = 'deepseek/deepseek-v4.1-flash-1214';
const TEE = 'deepseek/deepseek-v4.1-flash-1214:tee';

describe('isModelId', () => {
  it('takes every provider id it took before', () => {
    for (const id of ['opus', 'sonnet', 'claude-opus-4-1', 'claude-sonnet-4-5-20250929', 'gpt-6.3-astra', 'gemini-helium-high', 'x'.repeat(64)]) {
      expect(isModelId(id)).toBe(true);
      expect(isProviderModelId(id)).toBe(true);
      expect(isOpenRouterId(id)).toBe(false);
    }
  });

  it('takes an OpenRouter id, base and variant, and says which shape it is', () => {
    for (const id of [OR, TEE, 'meta-llama/llama-4:free', 'openai/gpt-oss-120b', 'x-ai/grok-5']) {
      expect(isModelId(id)).toBe(true);
      expect(isOpenRouterId(id)).toBe(true);
      expect(isProviderModelId(id)).toBe(false);
      expect(toolForModelId(id)).toBe('codex');
      expect(asOpenRouterId(id)).toBe(id);
    }
    expect(toolForModelId('opus')).toBeNull();
  });

  it('refuses anything that is not one of the two shapes', () => {
    for (const bad of [
      '', ' ', 'opus ', 'a b', 'x'.repeat(65), `a/${'b'.repeat(120)}`, 'a/b/c', '/abs', 'a/', '/b', 'a/../b', 'a/..',
      'a/b;rm -rf', 'a/b$(x)', 'a/b`x`', "a/b'", 'a/b"', 'a/b:', 'a/b:c:d', '~deepseek/latest', 'a/~b', 'opus[1m]', 'a\\b',
      'a/b\n', null, undefined, 7, {},
    ]) {
      expect(isModelId(bad)).toBe(false);
      expect(modelIdOrEmpty(bad)).toBe('');
    }
  });

  it('sanitizeModel is the same rule: an OpenRouter id comes out unchanged', () => {
    expect(sanitizeModel(OR)).toBe(OR);
    expect(sanitizeModel(TEE)).toBe(TEE);
    expect(sanitizeModel('opus')).toBe('opus');
    expect(sanitizeModel('a b')).toBe('');
  });
});
