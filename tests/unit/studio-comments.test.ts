/**
 * Comments on a Studio asset (plan studio-video C2, criterion 10): place (x, y, w, h), second,
 * version and layer are checked numbers, kept on read, write and merge, refused on any other
 * board; the agent's list prints each comment's place, its frame PNG and its region crop.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createWhiteboard } from '../../src/lib/whiteboards/store.js';
import { addComment, listComments, mergeCommentsJson, parseComments, serializeComments, type BoardComment } from '../../src/lib/whiteboards/comments.js';
import { commentsForAgent, renderCommentsForAgent } from '../../src/lib/whiteboards/comments-ask.js';
import { createAssetBoard, patchStudio, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { addVersion } from '../../src/lib/studio/versions.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

let w: StudioWorld;
const savedHome = process.env.HOME;
beforeEach(() => { w = studioWorld(); process.env.HOME = w.home; });
afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

const owner = { author: 'Mehmet', by: 'owner' as const };

async function video(): Promise<{ slug: string; home: AssetHome }> {
  const slug = await createAssetBoard(w.root, { name: 'Clip', kind: 'video' });
  await patchStudio(w.root, slug, { size: [320, 240] });
  const home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
  await addVersion(home, w.mp4('a.mp4', 2));
  return { slug, home };
}

describe('C2 fields', () => {
  it('a video comment keeps x, y, w, h, t, version; the box is clamped to the asset', async () => {
    const { slug } = await video();
    const c = await addComment(w.root, slug, { ...owner, text: 'logo late', x: 300, y: 200, w: 100, h: 100, t: 1200, version: 1 });
    expect(c).toMatchObject({ x: 300, y: 200, w: 20, h: 40, t: 1200, version: 1 });
    expect(listComments(w.root, slug)[0]).toMatchObject({ w: 20, h: 40, t: 1200, version: 1 });
  });
  it('bad numbers are dropped on read; t only on a video; place only on an asset', async () => {
    const parsed = parseComments(JSON.stringify({ comments: [{ id: 'cabc12345', author: 'a', by: 'owner', at: '2026-12-08T00:00:00Z', x: 1, y: 2, w: -3, h: 'x', t: Infinity, version: 0, layer: 'BAD LAYER', text: 'x', replies: [] }] }));
    expect(parsed[0]).not.toHaveProperty('w');
    expect(parsed[0]).not.toHaveProperty('t');
    expect(parsed[0]).not.toHaveProperty('version');
    expect(parsed[0]).not.toHaveProperty('layer');
    const img = await createAssetBoard(w.root, { name: 'Img', kind: 'image' });
    await expect(addComment(w.root, img, { ...owner, text: 'x', x: 1, y: 1, t: 500 })).rejects.toThrow(/only for a video/);
    const plain = createWhiteboard(w.root, 'Plain', '', { by: 'agent' }).slug;
    await expect(addComment(w.root, plain, { ...owner, text: 'x', x: 1, y: 1, w: 10, h: 10 })).rejects.toThrow(/Studio/);
  });
  it('an old comment file reads unchanged; the merge keeps size and place', () => {
    const base: BoardComment = { id: 'cabc12345', author: 'a', by: 'owner', at: '2026-12-08T00:00:00.000Z', x: 1, y: 2, text: 'x', replies: [] };
    const text = serializeComments([base]);
    expect(parseComments(text)).toEqual([base]);
    const ours = serializeComments([{ ...base, size: 'phone' }]);
    const theirs = serializeComments([{ ...base, w: 5, h: 6, t: 100, version: 2 }]);
    const merged = parseComments(mergeCommentsJson(text, ours, theirs))[0]!;
    expect(merged.w === 5 || merged.size === 'phone').toBe(true);
    const both = parseComments(mergeCommentsJson(text, text, theirs))[0]!;
    expect(both).toMatchObject({ w: 5, h: 6, t: 100, version: 2 });
  });
});

describe('the agent\'s list (criterion 10)', () => {
  it('prints the place, the frame PNG and the region crop with the Studio pointer', async () => {
    const { slug } = await video();
    const c = await addComment(w.root, slug, { ...owner, text: 'logo late', x: 10, y: 10, w: 50, h: 40, t: 1000, version: 1 });
    const list = commentsForAgent(w.root, slug, [c.id]);
    const place = list.comments[0]!.place!;
    expect(place.line).toBe('at 0:01.000, on r1, point (10, 10), box 50×40');
    expect(existsSync(place.frame!) && existsSync(place.crop!)).toBe(true);
    expect(readFileSync(place.crop!).subarray(1, 4).toString()).toBe('PNG');
    expect(list.pointer).toMatch(/Studio video/);
    const text = renderCommentsForAgent(list);
    expect(text).toContain(c.id);
    expect(text).toContain('frame: ');
    expect(text).toContain('region crop: ');
  });

  // studio-ajan-farkindalik (2026-12-08): a comment on an imported video told the agent to fix
  // Remotion code that was not there, and `studio render` refuses such a video.
  it('a video with no Remotion project is fixed as a new version, never by a render', async () => {
    const { slug } = await video();
    const c = await addComment(w.root, slug, { ...owner, text: 'trim the end', x: 1, y: 1, t: 500, version: 1 });
    const { pointer } = commentsForAgent(w.root, slug, [c.id]);
    expect(pointer).toContain('This video has no Remotion project');
    expect(pointer).toContain(`dreamcontext studio version add ${slug} <file>`);
    expect(pointer).not.toContain(`studio render ${slug}`);
  });

  it('a video with a Remotion project is fixed in its code and rendered', async () => {
    w.remotion('notch');
    const slug = await createAssetBoard(w.root, { name: 'Notch', kind: 'video', repo: '~remotion', dir: 'notch', composition: 'Main' });
    const c = await addComment(w.root, slug, { ...owner, text: 'logo late', x: 1, y: 1, t: 500 });
    const { pointer } = commentsForAgent(w.root, slug, [c.id]);
    expect(pointer).toContain(`dreamcontext studio render ${slug}`);
    expect(pointer).not.toContain('no Remotion project');
  });
});
