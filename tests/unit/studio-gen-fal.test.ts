/**
 * fal's edge (plan studio-video S4, S5, criterion 16): the key comes only from the vault's
 * project-root .env (never a linked or Remotion project's), only in the Authorization header of a
 * queue request, and never in an error; results download only from fal's media hosts (a redirect
 * too), bounded; a failure leaves no half file and is not retried.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { allowedMediaUrl, allowedQueueUrl, download, FalError, MAX_RESULT_BYTES, readFalKey, submit, type FetchLike } from '../../src/lib/studio/gen/fal.js';
import { createAssetBoard, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { addVersion } from '../../src/lib/studio/versions.js';
import { addProposal, cardOf } from '../../src/lib/studio/gen/proposals.js';
import { resumeRunning, runningOf, startProposal } from '../../src/lib/studio/gen/run.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

let w: StudioWorld;
const savedHome = process.env.HOME;
const KEY = 'fal-secret-abcdef123456';
beforeEach(() => { w = studioWorld(); process.env.HOME = w.home; });
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

const res = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  status, ok: status >= 200 && status < 300, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  json: async () => body, arrayBuffer: async () => new ArrayBuffer(8),
});

describe('the key (S4)', () => {
  it('only from the vault project root .env, never a Remotion project\'s', () => {
    const p = w.remotion('notch');
    writeFileSync(join(p, '.env'), `FAL_KEY=${KEY}\n`);
    expect(readFalKey(w.root)).toBeNull();
    writeFileSync(join(w.project, '.env'), `export FAL_KEY='${KEY}'\n`);
    expect(readFalKey(w.root)).toBe(KEY);
  });
  it('never in an error message', async () => {
    const f: FetchLike = async () => res(401, { detail: `bad key ${KEY}` });
    const err = await submit(f, KEY, 'fal-ai/nano-banana', { prompt: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FalError);
    expect((err as Error).message).not.toContain(KEY);
    expect((err as Error).message).toContain('[FAL_KEY]');
  });
});

describe('addresses (S5)', () => {
  it('queue and media host lists', () => {
    expect(allowedQueueUrl('https://queue.fal.run/fal-ai/x')).toBeTruthy();
    for (const bad of ['http://queue.fal.run/x', 'https://queue.fal.run.evil.com/x', 'https://u:p@queue.fal.run/x', 'https://queue.fal.run:444/x']) expect(allowedQueueUrl(bad)).toBeNull();
    expect(allowedMediaUrl('https://v3.fal.media/files/a.png')).toBeTruthy();
    for (const bad of ['https://evil.com/a.png', 'http://v3.fal.media/a.png', 'https://fal.media.evil.com/a', 'file:///etc/passwd']) expect(allowedMediaUrl(bad)).toBeNull();
  });
  it('a redirect off the list, a body over the cap and a host off the list are refused', async () => {
    const dest = join(w.base, 'out.bin');
    const redirect: FetchLike = async () => res(302, {}, { location: 'https://evil.com/x.png' });
    await expect(download(redirect, 'https://v3.fal.media/a.png', dest, 'image')).rejects.toMatchObject({ code: 'refused_host' });
    const big: FetchLike = async () => res(200, {}, { 'content-length': String(MAX_RESULT_BYTES.image + 1) });
    await expect(download(big, 'https://v3.fal.media/a.png', dest, 'image')).rejects.toMatchObject({ code: 'too_big' });
    await expect(download(big, 'https://evil.com/a.png', dest, 'image')).rejects.toMatchObject({ code: 'refused_host' });
    expect(existsSync(dest)).toBe(false);
  });
});

describe('a failed run (S5)', () => {
  it('a result off fal\'s hosts fails the proposal, leaves no file, adds no version, and is not retried', async () => {
    writeFileSync(join(w.project, '.env'), `FAL_KEY=${KEY}\n`);
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    const home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
    await addVersion(home, w.png('v1.png'));
    const p = await addProposal(home, slug, { target: 'new-version', model: 'nano-banana', params: {}, prompt: 'a logo', refs: [] });
    let submits = 0;
    const f: FetchLike = async (url, init) => {
      if (init?.method === 'POST') { submits++; return res(200, { request_id: 'req-abcdefgh' }); }
      if (url.endsWith('/status')) return res(200, { status: 'COMPLETED' });
      if (url.includes('/requests/')) return res(200, { images: [{ url: 'https://evil.com/x.png' }] });
      return res(404, {});
    };
    const started = await startProposal(w.root, slug, p.id, cardOf(home, slug, p).shown, { fetch: f, sleep: async () => {} });
    const done = await started.done;
    expect(done.state).toBe('failed');
    expect(done.error).toMatch(/not on a fal media address/);
    expect(submits).toBe(1);
    expect(readdirSync(join(home.local, 'gen')).filter((n) => n.endsWith('.download'))).toEqual([]);
    expect(readdirSync(home.versions).filter((n) => /^v\d+\.png$/.test(n))).toEqual(['v1.png']);
    expect(JSON.stringify(done)).not.toContain(KEY);
  });

  it('a paid job whose status read fails stays running and is fetched on the next look, never paid again', async () => {
    writeFileSync(join(w.project, '.env'), `FAL_KEY=${KEY}\n`);
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    const home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
    await addVersion(home, w.png('v1.png'));
    const p = await addProposal(home, slug, { target: 'new-version', model: 'nano-banana', params: {}, prompt: 'a logo', refs: [] });
    let submits = 0;
    let down = true;
    const png = readFileSync(w.png('out.png', 64, 64, 'red'));
    const f: FetchLike = async (url, init) => {
      if (init?.method === 'POST') { submits++; return res(200, { request_id: 'req-abcdefgh' }); }
      if (down) return res(503, {});
      if (url.endsWith('/status')) return res(200, { status: 'COMPLETED' });
      if (url.includes('/requests/')) return res(200, { images: [{ url: 'https://v3.fal.media/files/x.png' }] });
      return { ...res(200, {}, { 'content-length': String(png.length) }), arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) };
    };
    const first = await (await startProposal(w.root, slug, p.id, cardOf(home, slug, p).shown, { fetch: f, sleep: async () => {} })).done;
    expect(first.state).toBe('running');
    expect(first.requestId).toBe('req-abcdefgh');
    expect(first.error).toMatch(/checked again/);
    down = false;
    expect(await resumeRunning(w.root, slug, { fetch: f, sleep: async () => {} })).toBe(1);
    const after = await runningOf(p.id)!;
    expect(after).toMatchObject({ state: 'done', result: { version: 2 } });
    expect(after.error).toBeUndefined();
    // The card says it in the C8 table's words, with its result.
    expect(cardOf(home, slug, after).copy).toMatchObject({ state: 'done', title: 'Done', body: 'v2 is the current version now, in the version strip.' });
    expect(submits).toBe(1);
  });

  it('fal\'s own FAILED answer ends the job', async () => {
    writeFileSync(join(w.project, '.env'), `FAL_KEY=${KEY}\n`);
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    const home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
    const p = await addProposal(home, slug, { target: 'new-version', model: 'nano-banana', params: {}, prompt: 'a logo', refs: [] });
    const f: FetchLike = async (_url, init) => (init?.method === 'POST' ? res(200, { request_id: 'req-abcdefgh' }) : res(200, { status: 'FAILED' }));
    const done = await (await startProposal(w.root, slug, p.id, cardOf(home, slug, p).shown, { fetch: f, sleep: async () => {} })).done;
    expect(done.state).toBe('failed');
    const copy = cardOf(home, slug, done).copy;
    expect(copy.title).toBe('The generation failed');
    expect(copy.body).toMatch(/change it and approve again/);
    expect(copy.buttons.map((b) => b.action)).toEqual(['change']);
  });

  it('a lasting 4xx on a paid job (an expired request id) ends it instead of polling forever', async () => {
    writeFileSync(join(w.project, '.env'), `FAL_KEY=${KEY}\n`);
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    const home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
    const p = await addProposal(home, slug, { target: 'new-version', model: 'nano-banana', params: {}, prompt: 'a logo', refs: [] });
    const f: FetchLike = async (_url, init) => (init?.method === 'POST' ? res(200, { request_id: 'req-abcdefgh' }) : res(404, { detail: 'not found' }));
    const done = await (await startProposal(w.root, slug, p.id, cardOf(home, slug, p).shown, { fetch: f, sleep: async () => {} })).done;
    expect(done.state).toBe('failed');
    expect(done.error).toMatch(/404/);
    expect(await resumeRunning(w.root, slug, { fetch: f, sleep: async () => {} })).toBe(0);
  });
});
