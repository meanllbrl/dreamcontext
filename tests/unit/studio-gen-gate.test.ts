/**
 * The spend gate (plan studio-video S3, C9, criteria 13-16): a proposal is validated on every read
 * and priced from the catalog (a price or a `by` in the file is never read); it runs only when the
 * card the owner saw still matches, only once, only with a key; the result is a new numbered
 * version, indexed, recorded in gen.json; nothing old is deleted. The CLI has no verb that spends.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAssetBoard, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { addVersion, listVersions } from '../../src/lib/studio/versions.js';
import { addProposal, cardOf, genFile, GenError, mutateProposals, readProposals } from '../../src/lib/studio/gen/proposals.js';
import { startProposal } from '../../src/lib/studio/gen/run.js';
import type { FetchLike } from '../../src/lib/studio/gen/fal.js';
import { listRecords } from '../../src/lib/media/store.js';
import { registerStudioCommand } from '../../src/cli/commands/studio.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

let w: StudioWorld;
let slug: string;
let home: AssetHome;
const savedHome = process.env.HOME;
const KEY = 'fal-test-key-1234567890';

beforeEach(async () => {
  w = studioWorld();
  process.env.HOME = w.home;
  slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
  home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
  await addVersion(home, w.png('v1.png', 320, 200));
});
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

const setKey = () => writeFileSync(join(w.project, '.env'), `OTHER=1\nFAL_KEY="${KEY}"\n`);

/** A fal that answers one image; every call is recorded. */
function fakeFal(result: Buffer, calls: { url: string; auth?: string }[] = []): FetchLike {
  return async (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    const json = (status: number, body: unknown) => ({ status, ok: status < 300, headers: { get: () => null }, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    if (url.startsWith('https://queue.fal.run/') && init?.method === 'POST') return json(200, { request_id: 'req-12345678' });
    if (url.endsWith('/status')) return json(200, { status: 'COMPLETED' });
    if (url.includes('/requests/')) return json(200, { images: [{ url: 'https://v3.fal.media/files/out.png' }] });
    if (url.startsWith('https://v3.fal.media/')) return { status: 200, ok: true, headers: { get: () => String(result.length) }, json: async () => ({}), arrayBuffer: async () => result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) };
    return json(404, {});
  };
}

const propose = () => addProposal(home, slug, { target: 'new-version', model: 'nano-banana-edit', params: {}, prompt: 'make the box red', refs: ['v1.png'], region: { x: 10, y: 10, w: 50, h: 40 } });

describe('validation (C9, criterion 13)', () => {
  it('unknown model, out-of-range param, a reference outside S1, a region outside the image: 400', async () => {
    const base = { target: 'new-version' as const, params: {}, prompt: 'x', refs: ['v1.png'] };
    const cases = [
      { ...base, model: 'gpt-image' },
      { ...base, model: 'nano-banana-edit', params: { num_images: 9 } },
      { ...base, model: 'nano-banana-edit', params: { num_images: 2 } },
      { ...base, model: 'nano-banana-edit', refs: ['../../../etc/passwd.png'] },
      { ...base, model: 'nano-banana-edit', region: { x: 300, y: 10, w: 100, h: 10 } },
    ];
    for (const c of cases) {
      const err = await addProposal(home, slug, c).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GenError);
      expect((err as GenError).status).toBe(400);
    }
    expect(readProposals(home)).toEqual([]);
  });
  it('a price and a by written in the file are never read', async () => {
    const p = await propose();
    await mutateProposals(home, (list) => ({ list: list.map((x) => ({ ...x, price: { total: 0 }, by: 'owner' } as never)), out: null }));
    const card = cardOf(home, slug, readProposals(home)[0]!);
    expect(card.by).toBe('agent');
    expect(card.price.total).toBe(0.0398);
    expect(card.uploads).toBe('The image and 1 reference (the region crop) are uploaded to fal.');
    expect(card.refs.map((r) => r.ref)).toEqual(['v1.png', `local:gen/${p.id}-crop.png`]);
    expect(JSON.parse(readFileSync(genFile(home), 'utf-8')).proposals[0].price).toBeUndefined();
  });
});

describe('the run (S3, criteria 13-15)', () => {
  it('no key: 409 no_key before anything changes', async () => {
    const p = await propose();
    const card = cardOf(home, slug, p);
    await expect(startProposal(w.root, slug, p.id, card.shown, { fetch: fakeFal(Buffer.alloc(0)) })).rejects.toMatchObject({ status: 409, code: 'no_key' });
    expect(readProposals(home)[0]!.state).toBe('proposed');
  });
  it('a card that changed after it was drawn (prompt or region): 409 changed', async () => {
    setKey();
    const p = await propose();
    const card = cardOf(home, slug, p);
    await mutateProposals(home, (list) => ({ list: list.map((x) => ({ ...x, region: { x: 12, y: 10, w: 50, h: 40 } })), out: null }));
    await expect(startProposal(w.root, slug, p.id, card.shown)).rejects.toMatchObject({ status: 409, code: 'changed' });
    await expect(startProposal(w.root, slug, p.id, 'deadbeef')).rejects.toMatchObject({ code: 'changed' });
  });
  it('the owner\'s matching click runs once; the result is v2, indexed and recorded; v1 stays', async () => {
    setKey();
    const p = await propose();
    const card = cardOf(home, slug, p);
    const calls: { url: string; auth?: string }[] = [];
    const out = readFileSync(w.png('out.png', 320, 200, 'red'));
    const started = await startProposal(w.root, slug, p.id, card.shown, { fetch: fakeFal(out, calls), sleep: async () => {} });
    await expect(startProposal(w.root, slug, p.id, card.shown)).rejects.toMatchObject({ status: 409, code: 'not_proposed' });
    const done = await started.done;
    expect(done).toMatchObject({ state: 'done', requestId: 'req-12345678', result: { file: 'v2.png', version: 2 }, usd: 0.0398, prompt: 'make the box red', model: 'nano-banana-edit' });
    expect(done.region).toEqual({ x: 10, y: 10, w: 50, h: 40 });
    expect(listVersions(home).map((v) => v.name)).toEqual(['v1.png', 'v2.png']);
    expect(listVersions(home)[1]!.meta).toMatchObject({ from: 'generate', gen: p.id, model: 'nano-banana-edit' });
    expect(listRecords(w.root).find((r) => r.asset?.version === 2)?.status).toBe('current');
    expect(calls.filter((c) => c.auth).every((c) => c.url.startsWith('https://queue.fal.run/'))).toBe(true);
    expect(calls.filter((c) => c.url.includes('fal.media')).every((c) => !c.auth)).toBe(true);
    expect(calls.filter((c) => c.url.startsWith('https://queue.fal.run/') && !c.url.includes('/requests/')).length).toBe(1);
  });
});

describe('the CLI (criterion 13)', () => {
  it('has no verb that runs or approves a generation', () => {
    const p = new Command();
    registerStudioCommand(p);
    const gen = p.commands.find((c) => c.name() === 'studio')!.commands.find((c) => c.name() === 'gen')!;
    expect(gen.commands.map((c) => c.name()).sort()).toEqual(['list', 'propose']);
    expect(existsSync(join(w.home, '.dreamcontext', 'studio-owned.json'))).toBe(false);
  });
});
