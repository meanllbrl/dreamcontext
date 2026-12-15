/**
 * Every version is indexed in the brain's picture store (plan studio-video C6, criteria 3 and 4):
 * the index picture is written to the project's `.studio/<slug>/` even for a video whose home is
 * `~/remotion`; the record carries the asset, prompt and tags; the newest is current under
 * `studio-<slug>` and leaves other subjects alone; the owner's later sentence with no picture word
 * brings the asset back in the Pictures block by its address; `media find --kind video` finds it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createAssetBoard, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { addVersion } from '../../src/lib/studio/versions.js';
import { indexVersion, subjectOf } from '../../src/lib/studio/index.js';
import { libraryState } from '../../src/lib/studio/state.js';
import { listRecords, readRecord, recordPicture, markCurrent } from '../../src/lib/media/store.js';
import { mediaSearch, picturesBlock } from '../../src/lib/media/recall.js';
import { promptPictures } from '../../src/lib/media/prompt.js';
import { probe } from '../../src/lib/studio/frames.js';
import { fakePng } from '../helpers/media-fixtures.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';
import { writeFileSync } from 'node:fs';

let w: StudioWorld;
const savedHome = process.env.HOME;
beforeEach(() => { w = studioWorld(); process.env.HOME = w.home; });
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

async function videoAsset(): Promise<{ slug: string; asset: StudioAsset; home: AssetHome }> {
  w.remotion('notch');
  const slug = await createAssetBoard(w.root, { name: 'Notch tanıtımı', kind: 'video', repo: '~remotion', dir: 'notch', composition: 'Main', tags: ['mavi terminal', 'notch'] });
  const row = readAsset(w.root, slug)!;
  const asset = row.asset as StudioAsset;
  const home = resolveAssetHome(w.root, slug, asset) as AssetHome;
  return { slug, asset, home };
}

describe('index (C6)', () => {
  it('a ~/remotion video is indexed from .studio/<slug>/ with a four-frame strip and a poster', async () => {
    const { slug, asset, home } = await videoAsset();
    const v = await addVersion(home, w.mp4('a.mp4', 2), { from: 'import' });
    expect(v.file.startsWith(join(w.home, 'remotion'))).toBe(true);
    const ix = indexVersion(w.root, { slug, title: 'Notch tanıtımı', asset, home, version: v, captionAllowed: false });
    expect(ix.index).toBe(join(w.project, '.studio', slug, 'index-r1.jpg'));
    expect(existsSync(ix.index) && existsSync(ix.poster)).toBe(true);
    const p = probe(ix.index);
    expect(p.width).toBe(4 * 320);
    expect(ix.record.asset).toEqual({ slug, kind: 'video', version: 1 });
    expect(ix.record.status).toBe('current');
    expect(ix.record.kept).toBeTruthy();
    expect(ix.record.tags).toEqual(expect.arrayContaining(['mavi-terminal', 'notch']));
    expect(ix.record.captionBy).toBe('words');
  });

  it('the newer version is current, the older superseded; other subjects untouched', async () => {
    const { slug, asset, home } = await videoAsset();
    const other = join(w.root, 'tmp', 'other.png');
    execFileSync('mkdir', ['-p', join(w.root, 'tmp')]);
    writeFileSync(other, fakePng('other'));
    const o = recordPicture(w.root, { path: other, source: 'agent', subjects: ['paywall'], caption: 'a paywall', captionBy: 'agent' })!;
    markCurrent(w.root, o.record.id, 'paywall');
    const v1 = await addVersion(home, w.mp4('a.mp4', 2));
    const i1 = indexVersion(w.root, { slug, title: 'Notch', asset, home, version: v1, captionAllowed: false });
    const v2 = await addVersion(home, w.mp4('b.mp4', 3));
    const i2 = indexVersion(w.root, { slug, title: 'Notch', asset, home, version: v2, prompt: 'slower ending', captionAllowed: false });
    expect(readRecord(w.root, i1.record.id)?.status).toBe('superseded');
    expect(readRecord(w.root, i2.record.id)?.status).toBe('current');
    expect(readRecord(w.root, i2.record.id)?.prompt).toBe('slower ending');
    expect(readRecord(w.root, o.record.id)?.status).toBe('current');
    expect(i2.record.subjects).toContain(subjectOf(slug));
  });

  it('the owner\'s sentence with no picture word brings the asset back by its address', async () => {
    const { slug, asset, home } = await videoAsset();
    const v = await addVersion(home, w.mp4('a.mp4', 2));
    indexVersion(w.root, { slug, title: 'Notch tanıtımı', asset, home, version: v, captionAllowed: false });
    const q = 'geçen haftaki mavi terminalli video';
    const out = promptPictures(w.root, { rawPrompt: q, search: q, cwd: w.project });
    expect(out.block).toContain(`studio:${slug} r1 (video)`);
    expect(picturesBlock(mediaSearch(w.root, 'mavi terminal'))).toContain(`studio:${slug} r1 (video)`);
  });

  it('Library search and media find --kind video find it by its tags', async () => {
    const { slug, asset, home } = await videoAsset();
    const v = await addVersion(home, w.mp4('a.mp4', 2));
    indexVersion(w.root, { slug, title: 'Notch tanıtımı', asset, home, version: v, captionAllowed: false });
    const lib = libraryState(w.root, { q: 'mavi terminal' });
    expect(lib.view).toBe('results');
    expect(lib.groups[0]!.items.map((i) => i.slug)).toEqual([slug]);
    const vids = listRecords(w.root).filter((r) => r.asset?.kind === 'video');
    expect(mediaSearch(w.root, 'terminal', { intent: true, records: vids }).map((h) => h.record.asset?.slug)).toEqual([slug]);
    const imgs = listRecords(w.root).filter((r) => r.asset?.kind === 'image');
    expect(imgs).toEqual([]);
  });

  it('an image is indexed as a shrunk copy, never the original path', async () => {
    const slug = await createAssetBoard(w.root, { name: 'Logo', kind: 'image' });
    const row = readAsset(w.root, slug)!;
    const asset = row.asset as StudioAsset;
    const home = resolveAssetHome(w.root, slug, asset) as AssetHome;
    const v = await addVersion(home, w.png('big.png', 3000, 1000));
    const ix = indexVersion(w.root, { slug, title: 'Logo', asset, home, version: v, captionAllowed: false });
    expect(probe(ix.index).width).toBe(2048);
    expect(ix.record.picture).toBe(ix.index);
    expect(ix.size).toEqual([3000, 1000]);
  });
});
