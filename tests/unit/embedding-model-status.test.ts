import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFakeModel } from '../helpers/fake-model.js';
import { E5_MODEL_FILES, checkModelFiles, removeBadModelFiles } from '../../src/lib/embeddings/model-files.js';

/**
 * Network-free coverage for the embedding-model *status* surface (the Settings
 * "Hybrid" card): disk-based download detection and the state-derivation logic.
 *
 * Every file this test writes is under ITS OWN temp HOME, built from that HOME, never from a
 * value the module computed. On 2026-12-07 this file wrote through the module's import-time
 * EMBED_MODEL_CACHE_DIR, which a shared module registry had already resolved against the real
 * HOME: the developer's ~/.dreamcontext/models got `{}` and a 1-byte onnx, and recall went
 * keyword-only everywhere without a word.
 */

const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
// The module is loaded while HOME is still the run's own: the dir must follow HOME at call time anyway.
const {
  EMBED_MODEL,
  embedModelCacheDir,
  isEmbedModelDownloaded,
  getEmbedModelStatus,
  isEmbedPackageInstalled,
} = await import('../../src/lib/embeddings/embedder.js');

const tmpHome = mkdtempSync(join(tmpdir(), 'dc-embhome-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
const modelRoot = join(tmpHome, '.dreamcontext', 'models', EMBED_MODEL);

beforeEach(() => {
  rmSync(join(tmpHome, '.dreamcontext'), { recursive: true, force: true });
});

afterAll(() => {
  rmSync(tmpHome, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
});

/** What the 2026-12-07 leak left behind: every file there, none of them real. */
function writeStubModel(): void {
  mkdirSync(join(modelRoot, 'onnx'), { recursive: true });
  writeFileSync(join(modelRoot, 'onnx', 'model_quantized.onnx'), 'x');
  writeFileSync(join(modelRoot, 'config.json'), '{}');
  writeFileSync(join(modelRoot, 'tokenizer.json'), '{}');
}

describe('embedding model status', () => {
  it('resolves the cache dir from HOME at every call, not once at import', () => {
    expect(embedModelCacheDir()).toBe(join(tmpHome, '.dreamcontext', 'models'));
    const other = mkdtempSync(join(tmpdir(), 'dc-embhome-other-'));
    try {
      process.env.HOME = other;
      process.env.USERPROFILE = other;
      expect(embedModelCacheDir()).toBe(join(other, '.dreamcontext', 'models'));
    } finally {
      process.env.HOME = tmpHome;
      process.env.USERPROFILE = tmpHome;
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('reports not_downloaded when no model files exist', () => {
    expect(isEmbedModelDownloaded()).toBe(false);
    const s = getEmbedModelStatus();
    expect(s.state).toBe('not_downloaded');
    expect(s.downloaded).toBe(false);
    expect(s.progress).toBe(0);
    expect(s.files).toEqual([]);
    expect(s.model).toBe(EMBED_MODEL);
    expect(typeof s.packageInstalled).toBe('boolean');
    expect(s.error).toBeNull();
    expect(s.errorCode).toBeNull();
  });

  it('treats a partial cache (onnx only, missing metadata) as NOT downloaded', () => {
    writeFakeModel(modelRoot, E5_MODEL_FILES, ['onnx/model_quantized.onnx']);
    expect(isEmbedModelDownloaded()).toBe(false);
    expect(getEmbedModelStatus().state).toBe('not_downloaded');
  });

  it('reports ready once all model files are present on disk', () => {
    writeFakeModel(modelRoot, E5_MODEL_FILES);
    expect(isEmbedModelDownloaded()).toBe(true);
    const s = getEmbedModelStatus();
    expect(s.state).toBe('ready');
    expect(s.downloaded).toBe(true);
    expect(s.progress).toBe(100);
  });

  it('a damaged copy (stub files) is NOT downloaded and the status says so', () => {
    writeStubModel();
    expect(isEmbedModelDownloaded()).toBe(false);
    const s = getEmbedModelStatus();
    expect(s.downloaded).toBe(false);
    expect(s.state).toBe('error');
    expect(s.errorCode).toBe('download_failed');
    expect(s.error).toMatch(/damaged.*onnx\/model_quantized\.onnx.*config\.json.*tokenizer\.json/);
  });

  it('package-installed probe returns a stable boolean (cached)', () => {
    const first = isEmbedPackageInstalled();
    expect(typeof first).toBe('boolean');
    expect(isEmbedPackageInstalled()).toBe(first);
  });
});

describe('model file integrity', () => {
  it('removes only the bad files of a damaged copy, so a download fetches them again', () => {
    writeFakeModel(modelRoot, E5_MODEL_FILES, ['onnx/model_quantized.onnx', 'tokenizer.json']);
    writeFileSync(join(modelRoot, 'config.json'), 'not json');
    expect(checkModelFiles(modelRoot, E5_MODEL_FILES)).toEqual({ ok: false, damaged: true, bad: ['config.json'] });
    expect(removeBadModelFiles(modelRoot, E5_MODEL_FILES)).toEqual(['config.json']);
    expect(existsSync(join(modelRoot, 'config.json'))).toBe(false);
    expect(existsSync(join(modelRoot, 'tokenizer.json'))).toBe(true);
    expect(checkModelFiles(modelRoot, E5_MODEL_FILES)).toEqual({ ok: false, damaged: false, bad: [] });
  });
});
