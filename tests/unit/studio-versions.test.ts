/**
 * Numbered versions (plan studio-video C3): never written over, never deleted, a failed number is
 * skipped, a file that is not what the asset holds is refused before it is copied anywhere.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as versions from '../../src/lib/studio/versions.js';
import { addVersion, commitVersion, failVersion, latestVersion, listVersions, reserveVersion, versionRecords } from '../../src/lib/studio/versions.js';
import { resolveAssetHome, type AssetHome } from '../../src/lib/studio/asset.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

let w: StudioWorld;
let home: AssetHome;
beforeEach(() => { w = studioWorld(); home = resolveAssetHome(w.root, 'logo', { kind: 'image', home: 'local' }) as AssetHome; });
afterEach(() => w.cleanup());

describe('versions (C3)', () => {
  it('numbers v1, v2 by content type and never writes over', async () => {
    const a = await addVersion(home, w.png('a.png'), { from: 'import' });
    const b = await addVersion(home, w.png('b.png', 320, 200, 'red'), { from: 'add', prompt: 'red box' });
    expect([a.name, b.name]).toEqual(['v1.png', 'v2.png']);
    expect(latestVersion(home)?.meta).toMatchObject({ n: 2, state: 'ready', prompt: 'red box' });
    expect(() => commitVersion(home, 1, w.png('c.png'))).toThrow();
    expect(listVersions(home).map((v) => v.n)).toEqual([1, 2]);
  });
  it('a failed number is skipped and listed as failed', async () => {
    await addVersion(home, w.png('a.png'));
    const n = await reserveVersion(home, { from: 'generate' });
    failVersion(home, n, 'fal said no');
    const next = await addVersion(home, w.png('b.png'));
    expect(n).toBe(2);
    expect(next.n).toBe(3);
    expect(versionRecords(home).map((r) => [r.n, r.state])).toEqual([[1, 'ready'], [2, 'failed'], [3, 'ready']]);
    expect(listVersions(home).map((v) => v.n)).toEqual([1, 3]);
  });
  it('refuses a file that is not an image by its bytes, copying nothing', async () => {
    const fake = join(w.base, 'fake.png');
    writeFileSync(fake, 'hello');
    await expect(addVersion(home, fake)).rejects.toThrow(/not an image/);
    let names: string[] = [];
    try { names = readdirSync(home.versions); } catch { names = []; }
    expect(names.filter((n) => !n.startsWith('.'))).toEqual([]);
  });
  it('a video asset takes only an mp4', async () => {
    const vh = resolveAssetHome(w.root, 'clip', { kind: 'video', home: 'local' }) as AssetHome;
    await expect(addVersion(vh, w.png('a.png'))).rejects.toThrow(/mp4/);
    expect((await addVersion(vh, w.mp4('a.mp4'))).name).toBe('r1.mp4');
  });
  it('no delete path exists', () => {
    expect(Object.keys(versions).filter((k) => /delete|remove/i.test(k))).toEqual([]);
  });
});
