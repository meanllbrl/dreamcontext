/**
 * ONE resolver for the whisper model: any variant of a model counts (full, q8, q5), the best
 * present wins, and "none" is a plain message, not a crash. The video-watching skill and
 * dictation both go through `locateModelFile` / `findModel`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { locateModelFile, findModel, NO_MODEL_MESSAGE } from '../../src/lib/voice/whisper.js';

let a: string;
let b: string;
beforeEach(() => {
  a = mkdtempSync(join(tmpdir(), 'dc-wm-a-'));
  b = mkdtempSync(join(tmpdir(), 'dc-wm-b-'));
});
afterEach(() => {
  rmSync(a, { recursive: true, force: true });
  rmSync(b, { recursive: true, force: true });
});
const put = (dir: string, name: string) => writeFileSync(join(dir, name), Buffer.alloc(1_200_000));

describe('whisper model resolver', () => {
  it('accepts a q5 copy when only that exists (the failure that started this)', () => {
    put(a, 'ggml-large-v3-turbo-q5_0.bin');
    expect(basename(locateModelFile('ggml-large-v3-turbo.bin', [a])!)).toBe('ggml-large-v3-turbo-q5_0.bin');
  });

  it('prefers full over q8 over q5, across folders', () => {
    put(a, 'ggml-large-v3-turbo-q5_0.bin');
    put(b, 'ggml-large-v3-turbo-q8_0.bin');
    expect(basename(locateModelFile('ggml-large-v3-turbo.bin', [a, b])!)).toBe('ggml-large-v3-turbo-q8_0.bin');
    put(b, 'ggml-large-v3-turbo.bin');
    expect(basename(locateModelFile('ggml-large-v3-turbo.bin', [a, b])!)).toBe('ggml-large-v3-turbo.bin');
  });

  it('does not mix up sizes: a medium file never answers for a small request', () => {
    put(a, 'ggml-medium.bin');
    put(a, 'ggml-small.en.bin');
    expect(locateModelFile('ggml-small.bin', [a])).toBeNull();
  });

  it('ignores a truncated file', () => {
    writeFileSync(join(a, 'ggml-base-q5_1.bin'), Buffer.alloc(10));
    expect(locateModelFile('ggml-base.bin', [a])).toBeNull();
  });

  it('findModel with no choice picks the best family present, variants included', () => {
    put(a, 'ggml-base-q5_1.bin');
    put(a, 'ggml-large-v3-turbo-q5_0.bin');
    const big = { memBytes: 64 * 1024 ** 3, cpuModel: 'Apple M2 Max', cores: 12 };
    expect(basename(findModel({}, { dirs: [a], machine: big })!)).toBe('ggml-large-v3-turbo-q5_0.bin');
  });

  it('says plainly what to get when nothing exists', () => {
    expect(findModel({}, { dirs: [a] })).toBeNull();
    expect(NO_MODEL_MESSAGE).toContain('curl -L');
    expect(NO_MODEL_MESSAGE).toContain('ggml-large-v3-turbo.bin');
  });
});
