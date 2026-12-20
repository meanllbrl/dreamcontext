/**
 * Render jobs (plan studio-video C5, S2, criterion 11): a fixed argv with `--no-install`, one job
 * record under a lock, a second start refused, a dead worker reads failed, progress from
 * `Rendered x/y`, success becomes the next version and is indexed, a failure skips its number.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAssetBoard, patchStudio, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { jobFile, partFile, readJob, renderArgv, RenderError, runRenderWorker, startRender } from '../../src/lib/studio/render.js';
import { listVersions, versionRecords } from '../../src/lib/studio/versions.js';
import { assetState } from '../../src/lib/studio/state.js';
import { listRecords } from '../../src/lib/media/store.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

let w: StudioWorld;
let slug: string;
let home: AssetHome;
const savedHome = process.env.HOME;
beforeEach(async () => {
  w = studioWorld();
  process.env.HOME = w.home;
  w.remotion('notch');
  slug = await createAssetBoard(w.root, { name: 'Notch', kind: 'video', repo: '~remotion', dir: 'notch', composition: 'Main' });
  home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
});
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

describe('render (C5, S2)', () => {
  it('the argv is fixed, no shell, --no-install, half scale for a preview', () => {
    const a = renderArgv(home, '/x/out.mp4', 'preview');
    expect(a.args).toEqual(['--no-install', 'remotion', 'render', join(home.project!, 'src', 'index.ts'), 'Main', '/x/out.mp4', '--scale', '0.5', '--overwrite']);
    expect(a.cwd).toBe(home.project);
    expect(renderArgv(home, '/x/o.mp4', 'export').args).not.toContain('--scale');
  });
  it('a second start is "already rendering"; the job is visible to a GET', async () => {
    const job = await startRender(w.root, slug, 'preview', 'agent', { spawnWorker: () => process.pid });
    expect(job).toMatchObject({ n: 1, state: 'running', by: 'agent', pid: process.pid });
    await expect(startRender(w.root, slug, 'preview', 'owner', { spawnWorker: () => process.pid })).rejects.toThrow(RenderError);
    expect(assetState(w.root, slug)!.view).toBe('rendering');
  });
  it('a job whose worker is gone reads failed', async () => {
    await startRender(w.root, slug, 'preview', 'agent', { spawnWorker: () => 999_999 });
    expect(readJob(home)?.state).toBe('failed');
    expect(assetState(w.root, slug)!.view).toBe('failed');
  });
  it('the worker reads progress, commits the version and indexes it', async () => {
    const src = w.mp4('render.mp4', 2);
    const job = await startRender(w.root, slug, 'preview', 'agent', { spawnWorker: () => process.pid });
    const seen: number[] = [];
    const res = await runRenderWorker(w.root, slug, job.n, 'preview', {
      run: async (_cmd, args, _cwd, onLine) => {
        onLine('Rendered 15/30');
        seen.push(readJob(home)!.progress);
        copyFileSync(src, args[5]!);
        onLine('Rendered 30/30');
        return { code: 0, tail: '' };
      },
    });
    expect(res.ok).toBe(true);
    expect(seen[0]).toBeCloseTo(0.5);
    expect(listVersions(home).map((v) => v.name)).toEqual(['r1.mp4']);
    expect(listRecords(w.root).some((r) => r.asset?.slug === slug && r.asset.version === 1)).toBe(true);
    expect(readJob(home)).toBeNull();
  });
  it('a finished render replaces a pinned older current', async () => {
    const src = w.mp4('render.mp4', 2);
    await patchStudio(w.root, slug, { current: 1 });
    const job = await startRender(w.root, slug, 'preview', 'agent', { spawnWorker: () => process.pid });
    await runRenderWorker(w.root, slug, job.n, 'preview', { run: async (_c, args) => { copyFileSync(src, args[5]!); return { code: 0, tail: '' }; } });
    expect(readAsset(w.root, slug)!.asset).not.toHaveProperty('current');
  });
  it('a failed render skips its number and leaves no part file', async () => {
    const job = await startRender(w.root, slug, 'preview', 'agent', { spawnWorker: () => process.pid });
    const res = await runRenderWorker(w.root, slug, job.n, 'preview', {
      run: async (_c, args) => { writeFileSync(args[5]!, 'half'); return { code: 1, tail: 'Error: composition Main not found' }; },
    });
    expect(res.ok).toBe(false);
    expect(readJob(home)).toMatchObject({ state: 'failed' });
    expect(versionRecords(home).map((r) => [r.n, r.state])).toEqual([[1, 'failed']]);
    const next = await startRender(w.root, slug, 'preview', 'agent', { spawnWorker: () => process.pid });
    expect(next.n).toBe(2);
    expect(() => readJob(home)).not.toThrow();
    expect(jobFile(home)).toContain('out/studio');
    expect(partFile(home, 1)).toMatch(/r1\.rendering\.mp4$/);
  });
});
