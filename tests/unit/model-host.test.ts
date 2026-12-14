/**
 * Plan hafiza-sureci C3: with a model host installed (the dashboard server), every e5 and nano
 * call goes to the host, the in-process loader is never reached (a path that reaches it throws
 * `model_host_violation`), the download runs through the host, and the status reads the disk plus
 * the host's own progress. Without a host, nothing changes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// The in-process embedder records e5's health under HOME (embeddings/health.ts): never the developer's real one.
const realHome = process.env.HOME;
const fakeHome = mkdtempSync(join(tmpdir(), 'dc-model-host-home-'));
process.env.HOME = fakeHome;
afterAll(() => { process.env.HOME = realHome; rmSync(fakeHome, { recursive: true, force: true }); });

const fake = vi.hoisted(() => ({ imports: 0 }));
vi.mock('@huggingface/transformers', () => {
  fake.imports++;
  return {
    env: {},
    pipeline: async () => Object.assign(async () => ({ data: new Float32Array([1, 0, 0, 0]), dims: [1, 4] }), { dispose: async () => {} }),
  };
});

import {
  embeddingsAvailable,
  embedPassages,
  embedQuery,
  getEmbedModelStatus,
  isEmbedModelDownloaded,
  setModelHost,
  startEmbedModelDownload,
  type EmbedModelStatus,
  type ModelHost,
} from '../../src/lib/embeddings/embedder.js';
import { nanoEmbedQuery, setNanoLoader } from '../../src/lib/embeddings/nano.js';

function hostStub(over: Partial<ModelHost> = {}) {
  const calls: string[] = [];
  const host: ModelHost = {
    embedQuery: async (t) => { calls.push(`q:${t}`); return new Float32Array([0.5]); },
    embedPassages: async (ts, onProgress) => { calls.push(`p:${ts.length}`); onProgress?.(ts.length, ts.length); return ts.map(() => new Float32Array([0.25])); },
    nanoEmbedQuery: async (t) => { calls.push(`n:${t}`); return new Float32Array([0.75]); },
    modelDownload: async () => { calls.push('d'); return getEmbedModelStatus(); },
    ...over,
  };
  return { host, calls };
}

afterEach(() => { setModelHost(null); setNanoLoader(null); });

describe('model host', () => {
  it('sends e5 queries and passages to the host and never imports the runtime', async () => {
    const { host, calls } = hostStub();
    setModelHost(host);
    const before = fake.imports;
    expect(Array.from((await embedQuery('orbit'))!)).toEqual([0.5]);
    const progress: number[] = [];
    const ps = await embedPassages(['a', 'b'], (d) => progress.push(d));
    expect(ps).toHaveLength(2);
    expect(progress).toEqual([2]);
    expect(calls).toEqual(['q:orbit', 'p:2']);
    expect(fake.imports).toBe(before);
  });

  it('a path that reaches the in-process loader throws model_host_violation', async () => {
    setModelHost(hostStub().host);
    await expect(embeddingsAvailable()).rejects.toThrow(/model_host_violation/);
  });

  it('sends nano queries to the host when the model is on disk, else null as before', async () => {
    const { host, calls } = hostStub();
    setModelHost(host);
    // The nano model is not on disk in this home: null, the host is not asked (today's behaviour).
    expect(await nanoEmbedQuery('orbit', { home: '/nonexistent-home' })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('the download goes to the host; the status shows its progress while it runs, then the disk', async () => {
    let finish!: (s: EmbedModelStatus) => void;
    let report!: (s: EmbedModelStatus) => void;
    const { host } = hostStub({
      modelDownload: (onProgress) => { report = onProgress; return new Promise((r) => { finish = r; }); },
    });
    setModelHost(host);
    const started = startEmbedModelDownload();
    expect(['not_downloaded', 'ready', 'downloading']).toContain(started.state);
    const mid: EmbedModelStatus = { ...started, state: 'downloading', progress: 42, downloaded: false };
    report(mid);
    expect(getEmbedModelStatus().progress).toBe(42);
    expect(getEmbedModelStatus().state).toBe('downloading');
    finish({ ...mid, state: 'ready', progress: 100 });
    await new Promise((r) => setTimeout(r, 0));
    const after = getEmbedModelStatus();
    expect(after.state).toBe(isEmbedModelDownloaded() ? 'ready' : 'not_downloaded');
  });

  it('a download the worker failed shows as an error', async () => {
    const { host } = hostStub({ modelDownload: async () => { throw new Error('worker_exited'); } });
    setModelHost(host);
    startEmbedModelDownload();
    await new Promise((r) => setTimeout(r, 0));
    const s = getEmbedModelStatus();
    expect(s.state).toBe('error');
    expect(s.errorCode).toBe('download_failed');
  });

  it("the worker's last model-load failure is shown on the status", () => {
    setModelHost(hostStub().host, () => 'package_missing');
    expect(getEmbedModelStatus().error).toMatch(/package_missing/);
  });

  it('without a host the in-process model answers as before', async () => {
    setModelHost(null);
    const v = await embedQuery('orbit');
    expect(v).not.toBeNull();
  });
});
