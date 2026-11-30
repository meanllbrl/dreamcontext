/**
 * Plan dev-json-bolme C4: a warm dashboard server lets go of the recall models and the parsed recall data
 * after a quiet spell (30 min by default), never while a model call is running, and the next request loads
 * them again and answers the same. The model runtime is a counting fake here (no download, no ONNX).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ loads: 0, disposed: 0, gate: null as Promise<void> | null }));

vi.mock('@huggingface/transformers', () => ({
  env: {},
  pipeline: async () => {
    fake.loads++;
    const extractor = async (text: string | string[]) => {
      if (fake.gate) await fake.gate;
      const t = Array.isArray(text) ? text.join('|') : text;
      const v = new Float32Array(4);
      for (let i = 0; i < t.length; i++) v[i % 4] += t.charCodeAt(i) / 1000;
      return { data: v, dims: [1, 4] };
    };
    return Object.assign(extractor, { dispose: async () => { fake.disposed++; } });
  },
}));

import { embedQuery } from '../../src/lib/embeddings/embedder.js';
import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { releaseRecallIfIdle } from '../../src/server/routes/recall.js';

const MIN = 60_000;
let dir: string;
let root: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-idle-')));
  root = join(dir, 'proj', '_dream_context');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'orbit.md'), '---\nname: orbit\ndescription: orbit tiles\n---\n## Tiles\nsquare orbit tiles\n');
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('idle release (C4)', () => {
  it('releases nothing inside the window; after it, the model is disposed and reloads with the same answer', async () => {
    const first = await embedQuery('orbit tiles');
    expect(fake.loads).toBe(1);
    expect(releaseRecallIfIdle(Date.now())).toBe(false);
    expect(releaseRecallIfIdle(Date.now() + 29 * MIN)).toBe(false);
    expect(fake.disposed).toBe(0);

    expect(releaseRecallIfIdle(Date.now() + 31 * MIN)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.disposed).toBe(1);

    const again = await embedQuery('orbit tiles');
    expect(fake.loads).toBe(2);
    expect(Array.from(again!)).toEqual(Array.from(first!));
  });

  it('never releases the model while a call of its own is running; the next tick does', async () => {
    await embedQuery('warm');
    const loads = fake.loads;
    const disposed = fake.disposed;
    let open!: () => void;
    fake.gate = new Promise<void>((r) => { open = r; });
    const running = embedQuery('a long index build');
    await new Promise((r) => setTimeout(r, 0));

    expect(releaseRecallIfIdle(Date.now() + 31 * MIN)).toBe(false);
    expect(fake.disposed).toBe(disposed);

    open();
    fake.gate = null;
    expect(await running).not.toBeNull();
    expect(fake.loads).toBe(loads);
    expect(releaseRecallIfIdle(Date.now() + 31 * MIN)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.disposed).toBe(disposed + 1);
  });

  it('drops the parsed corpus too: the next build reads the disk again and gives the same corpus', () => {
    buildCorpusCached(root);
    const a = buildCorpusCached(root);
    const parse = vi.spyOn(JSON, 'parse');
    buildCorpusCached(root);
    const warm = parse.mock.calls.length;
    releaseRecallIfIdle(Date.now() + 31 * MIN);
    parse.mockClear();
    const b = buildCorpusCached(root);
    const cold = parse.mock.calls.length;
    parse.mockRestore();
    // Warm: only the small per-call reads (config); cold: the cache manifest and buckets are parsed again.
    expect(cold).toBeGreaterThan(warm);
    expect(b.map((d) => [d.relPath, d.title, d.body])).toEqual(a.map((d) => [d.relPath, d.title, d.body]));
  });
});
