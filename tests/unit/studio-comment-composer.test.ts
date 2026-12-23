/**
 * Studio's one-click comment: where the floating composer sits, the outline the frame answers with,
 * and the pictures a comment keeps, from the pasted file to the agent's list.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { placePop, placeSheet, visibleRect, type Rect } from '../../dashboard/src/pages/design/studio/popPlace';
import { readProtoMessage } from '../../dashboard/src/pages/design/designModel';
import { createWhiteboard } from '../../src/lib/whiteboards/store.js';
import { addComment, listComments, mergeCommentsJson, PICTURE_ONLY_TEXT, replyToComment } from '../../src/lib/whiteboards/comments.js';
import { commentState } from '../../src/lib/studio/comment-state.js';
import { commentsForAgent, renderCommentsForAgent } from '../../src/lib/whiteboards/comments-ask.js';

const view: Rect = { left: 0, top: 0, right: 1280, bottom: 800 };
const pop = { w: 340, h: 120 };
const rect = (left: number, top: number, w: number, h: number): Rect => ({ left, top, right: left + w, bottom: top + h });
const covers = (p: { left: number; top: number }, a: Rect) => p.left < a.right && p.left + pop.w > a.left && p.top < a.bottom && p.top + pop.h > a.top;

describe('where the floating composer sits', () => {
  it('beside the part, on the first side with room, never over it and always inside the window', () => {
    for (const a of [rect(400, 300, 100, 40), rect(1200, 300, 60, 40), rect(20, 760, 1240, 30), rect(20, 10, 1240, 30), rect(1230, 780, 40, 15), rect(0, 0, 30, 30)]) {
      const p = placePop(a, pop, view);
      expect(p.fits).toBe(true);
      expect(covers(p, a)).toBe(false);
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.top).toBeGreaterThanOrEqual(8);
      expect(p.left + pop.w).toBeLessThanOrEqual(1272);
      expect(p.top + pop.h).toBeLessThanOrEqual(792);
    }
  });
  it('lines up with the clicked spot along a tall part', () => {
    expect(placePop(rect(400, 50, 200, 700), pop, view, rect(450, 400, 26, 26))).toMatchObject({ left: 612, top: 400 });
  });
  it('a part as large as the window says so and still stays inside', () => {
    const p = placePop(rect(0, 0, 1280, 800), pop, view);
    expect(p.fits).toBe(false);
    expect(p.left + pop.w).toBeLessThanOrEqual(1272);
  });
  it('a phone gets the full width at the foot, or the top when the part is down there', () => {
    const phone: Rect = { left: 0, top: 0, right: 390, bottom: 500 };
    expect(placeSheet(rect(20, 60, 80, 40), 120, phone)).toEqual({ left: 8, width: 374, top: 372 });
    expect(placeSheet(rect(20, 440, 80, 40), 120, phone).top).toBe(8);
  });
  it('a part scrolled out of its stage has nothing to hang on', () => {
    expect(visibleRect(rect(0, 900, 10, 10), view)).toBeNull();
  });
});

describe('the part under the click', () => {
  const win = {};
  const read = (data: unknown) => readProtoMessage({ source: win, data }, win);
  it('is read only as a real box', () => {
    expect(read({ type: 'dc-proto-part', n: 179000000000001, x: 1, y: 2, w: 30, h: 40 })).toEqual({ type: 'dc-proto-part', n: 179000000000001, x: 1, y: 2, w: 30, h: 40 });
    expect(read({ type: 'dc-proto-part', n: 3, x: 1, y: 2, w: 0, h: 40 })).toBeNull();
    expect(read({ type: 'dc-proto-part', n: '3', x: 1, y: 2, w: 5, h: 40 })).toBeNull();
    expect(read({ type: 'dc-proto-part', n: 3, x: NaN, y: 2, w: 5, h: 40 })).toBeNull();
  });
});

describe('one shared click, every surface', () => {
  const src = (f: string) => readFileSync(`dashboard/src/pages/design/${f}`, 'utf8');
  it('each surface hangs the same composer on the shared layer and has no field of its own', () => {
    for (const f of ['ScreenStage.tsx', 'SystemPages.tsx', 'studio/AssetPage.tsx']) {
      expect(src(f)).toContain('useSpotComments<');
      expect(src(f)).toMatch(/pop=\{/);
      expect(src(f)).not.toContain('dsn-draft"');
    }
  });
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe("a comment's pictures", () => {
  let dir: string;
  let root: string;
  let shot: string;
  const input = (pictures: unknown, text: unknown = 'look here') => ({ text, x: 1, y: 2, author: 'Owner', by: 'owner' as const, pictures, projectRoot: dir });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-comment-pics-'));
    root = join(dir, '_dream_context');
    mkdirSync(join(root, 'whiteboards'), { recursive: true });
    mkdirSync(join(root, 'tmp'), { recursive: true });
    shot = join(root, 'tmp', 'paste.png');
    writeFileSync(shot, PNG);
    createWhiteboard(root, 'Flow');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a pasted picture is kept beside the board and handed to the agent as a file path', async () => {
    const c = await addComment(root, 'flow', input([shot]));
    expect(c.pictures).toHaveLength(1);
    // The upload is temporary: the comment keeps its own copy.
    rmSync(shot);
    const list = commentsForAgent(root, 'flow', [c.id]);
    const file = list.comments[0].pictures![0];
    expect(readFileSync(file).equals(PNG)).toBe(true);
    expect(renderCommentsForAgent(list)).toContain(`picture (open it): ${file}`);
    expect(listComments(root, 'flow')[0].pictures).toEqual(c.pictures);
  });
  it('a reply keeps its picture too, and a picture alone is a comment', async () => {
    const c = await addComment(root, 'flow', input([shot], ''));
    expect(c.text).toBe(PICTURE_ONLY_TEXT);
    const after = await replyToComment(root, 'flow', c.id, { text: 'and this', author: 'Owner', by: 'owner', pictures: [shot], projectRoot: dir });
    expect(after.replies[0].pictures).toEqual(c.pictures);
  });
  it("an owner's reply with only a picture ends \"Waiting for you\"; an answer the agent noted down survives beside it", async () => {
    const c = await addComment(root, 'flow', { x: 1, y: 1, text: 'softer', author: 'Owner', by: 'owner' });
    const asked = await replyToComment(root, 'flow', c.id, { text: 'warm or cold?', author: 'Claude', by: 'agent' });
    expect(commentState(asked, []).state).toBe('waiting');
    await new Promise((r) => { setTimeout(r, 5); });
    const answered = await replyToComment(root, 'flow', c.id, { text: '', author: 'Owner', by: 'owner', pictures: [shot], projectRoot: dir });
    expect(commentState(answered, []).state).toBe('open');
    await replyToComment(root, 'flow', c.id, { text: 'he said warm', author: 'Claude', by: 'agent', ownerAnswer: true });
    const [read] = listComments(root, 'flow');
    expect(read.replies[1].pictures).toHaveLength(1);
    expect(read.replies[2].ownerAnswer).toBe(true);
    expect(commentState(read, []).state).toBe('open');
  });
  it('refuses a symlink, a file outside the project and a file that is no picture; nothing is saved', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'dc-outside-'));
    const secret = join(outside, 'secret.png');
    writeFileSync(secret, PNG);
    const link = join(root, 'tmp', 'link.png');
    symlinkSync(secret, link);
    symlinkSync(outside, join(root, 'tmp', 'dir'));
    const text = join(root, 'tmp', 'notes.png');
    writeFileSync(text, 'API_KEY=1');
    for (const bad of [link, secret, join(root, 'tmp', 'dir', 'secret.png'), join(root, 'tmp', '..', '..', '..', 'x.png'), text, 'tmp/paste.png', 7]) {
      await expect(addComment(root, 'flow', input([shot, bad]))).rejects.toThrow();
    }
    await expect(addComment(root, 'flow', input('paste.png'))).rejects.toThrow();
    expect(listComments(root, 'flow')).toEqual([]);
    rmSync(outside, { recursive: true, force: true });
  });
  it('a caller with no project (an agent, a guest) attaches none', async () => {
    const c = await addComment(root, 'flow', { ...input([shot]), projectRoot: undefined });
    expect(c.pictures).toBeUndefined();
    expect(readdirSync(join(root, 'whiteboards', 'flow'))).not.toContain('files');
  });
  it('a comment from before pictures reads as it was, and a merge keeps the pictures', async () => {
    const old = await addComment(root, 'flow', input(undefined));
    expect('pictures' in old).toBe(false);
    const withPic = await addComment(root, 'flow', input([shot]));
    const doc = (comments: unknown[]) => JSON.stringify({ comments });
    const merged = mergeCommentsJson(doc([old]), doc([old, withPic]), doc([old]));
    expect(merged).toContain(withPic.pictures![0]);
  });
});
