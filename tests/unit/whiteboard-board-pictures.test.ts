import { describe, it, expect } from 'vitest';
import {
  BoardPictures, FULL_AT_ONCE, croppedFileIds, dataUrlBytes, isPictureOf, liveFileIds, openViewCentre, picturesNearestFirst, putOriginal,
  type PictureFile,
} from '../../dashboard/src/components/whiteboard/boardPictures.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const img = (id: string, fileId: string, extra: Record<string, unknown> = {}) => ({ id, type: 'image', version: 1, fileId, ...extra });
const file = (id: string, mimeType = 'image/png', body = 'AQID'): PictureFile => ({ id, mimeType, dataURL: `data:${mimeType};base64,${body}` });
const httpError = (status: number, message = 'no') => Object.assign(new Error(message), { status, code: 'invalid' });

function harness(opts: { fail?: Record<string, unknown>; files?: Record<string, PictureFile | Error> } = {}) {
  const uploads: { id: string; bytes: number[]; mimeType: string }[] = [];
  const downloads: string[] = [];
  const pictures = new BoardPictures({
    upload: async (id, bytes, mimeType) => {
      uploads.push({ id, bytes: [...bytes], mimeType });
      if (opts.fail?.[id]) throw opts.fail[id];
    },
    download: async (id) => {
      downloads.push(id);
      const f = opts.files?.[id];
      if (!f) throw httpError(404);
      if (f instanceof Error) throw f;
      return f;
    },
  });
  return { pictures, uploads, downloads };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('board pictures: what the scene names', () => {
  it('lists each live picture\'s file once, never a deleted one or another element', () => {
    expect(liveFileIds([
      img('1', A), img('2', A), img('3', B, { isDeleted: true }), { id: 'r', type: 'rectangle', version: 1 }, null, img('4', ''),
    ])).toEqual([A]);
    expect(isPictureOf(img('1', A), new Set([A]))).toBe(true);
    expect(isPictureOf(img('1', B), new Set([A]))).toBe(false);
    expect(isPictureOf({ id: 'r', type: 'rectangle', fileId: A }, new Set([A]))).toBe(false);
  });

  it('reads a base64 data URL\'s bytes, and only that', () => {
    expect([...dataUrlBytes('data:image/png;base64,AQID')!]).toEqual([1, 2, 3]);
    expect(dataUrlBytes('data:image/png,abc')).toBeNull();
    expect(dataUrlBytes('https://example.com/x.png')).toBeNull();
    expect(dataUrlBytes('data:image/png;base64,***')).toBeNull();
  });
});

describe('board pictures: up, before the save that carries them', () => {
  it('sends a picture the page holds once, and never one the board already has', async () => {
    const h = harness();
    h.pictures.markStored([B]);
    h.pictures.remember({ [A]: file(A), [B]: file(B) });
    expect(await h.pictures.uploadPending([img('1', A), img('2', B)])).toEqual([]);
    expect(h.uploads).toEqual([{ id: A, bytes: [1, 2, 3], mimeType: 'image/png' }]);
    expect(await h.pictures.uploadPending([img('1', A), img('2', B)])).toEqual([]);
    expect(h.uploads).toHaveLength(1);
  });

  it('a picture the page never held (another window\'s) is not this page\'s to send', async () => {
    const h = harness();
    expect(await h.pictures.uploadPending([img('1', C)])).toEqual([]);
    expect(h.uploads).toHaveLength(0);
  });

  it('a refusal that cannot change is reported once per save and never sent again', async () => {
    const h = harness({ fail: { [A]: httpError(413, 'the picture is too large') } });
    h.pictures.remember({ [A]: file(A) });
    expect(await h.pictures.uploadPending([img('1', A)])).toEqual([A]);
    expect(h.pictures.refusal(A)).toBe('the picture is too large');
    expect(await h.pictures.uploadPending([img('1', A)])).toEqual([A]);
    expect(h.uploads).toHaveLength(1);
  });

  it('a type the board does not take is refused in the page, without a request', async () => {
    const h = harness();
    h.pictures.remember({ [A]: file(A, 'image/svg+xml') });
    expect(await h.pictures.uploadPending([img('1', A)])).toEqual([A]);
    expect(h.pictures.refusal(A)).toMatch(/PNG, JPEG, GIF or WebP/);
    expect(h.uploads).toHaveLength(0);
  });

  it('a failure that may pass throws (the save retries), and the next try sends it', async () => {
    const fail: Record<string, unknown> = { [A]: httpError(503) };
    const h = harness({ fail });
    h.pictures.remember({ [A]: file(A) });
    await expect(h.pictures.uploadPending([img('1', A)])).rejects.toMatchObject({ status: 503 });
    fail[A] = Object.assign(new Error('offline'), {});
    await expect(h.pictures.uploadPending([img('1', A)])).rejects.toThrow('offline');
    delete fail[A];
    expect(await h.pictures.uploadPending([img('1', A)])).toEqual([]);
    expect(h.uploads).toHaveLength(3);
    expect(h.pictures.refusal(A)).toBeUndefined();
  });
});

describe('board pictures: down, for every picture the page lacks', () => {
  it('fetches each missing picture once and hands it over; skips the ones held', async () => {
    const h = harness({ files: { [A]: file(A), [B]: file(B) } });
    const got: string[] = [];
    const scene = [img('1', A), img('2', A), img('3', B)];
    h.pictures.load(scene, (id) => id === B, (f) => got.push(f.id));
    h.pictures.load(scene, (id) => id === B, (f) => got.push(f.id));
    await flush();
    expect(h.downloads).toEqual([A]);
    expect(got).toEqual([A]);
    // Downloaded means stored: never sent back up.
    h.pictures.remember({ [A]: file(A) });
    expect(await h.pictures.uploadPending(scene)).toEqual([]);
    expect(h.uploads).toHaveLength(0);
  });

  it('one gone on disk stays a placeholder; one that failed otherwise is asked again', async () => {
    const h = harness({ files: { [B]: Object.assign(new Error('offline'), {}) } });
    const scene = [img('1', A), img('2', B)];
    h.pictures.load(scene, () => false, () => {});
    await flush();
    h.pictures.load(scene, () => false, () => {});
    await flush();
    expect(h.downloads).toEqual([A, B, B]);
  });

  it('never fetches the page\'s own picture before it is sent', async () => {
    const h = harness({ files: {} });
    h.pictures.remember({ [A]: file(A) });
    h.pictures.load([img('1', A)], () => false, () => {});
    await flush();
    expect(h.downloads).toEqual([]);
  });
});

describe('picturesNearestFirst (a board opens with the pictures on screen first)', () => {
  const at = (id: string, fileId: string, x: number, y: number) => img(id, fileId, { x, y, width: 100, height: 100 });

  it('orders by the distance from the view middle to each picture box, inside first', () => {
    const els = [at('1', A, 5000, 5000), at('2', B, 0, 0), at('3', C, 900, 0)];
    expect(picturesNearestFirst(els, { x: 50, y: 50 })).toEqual([B, C, A]);
    expect(picturesNearestFirst(els, { x: 5050, y: 5050 })).toEqual([A, C, B]);
  });

  it('a picture used twice counts its nearest copy; deleted ones are left out', () => {
    const els = [at('1', A, 9000, 0), at('2', B, 300, 0), at('3', A, 0, 0), at('4', C, 0, 0)];
    els[3] = { ...els[3], isDeleted: true };
    expect(picturesNearestFirst(els, { x: 0, y: 0 })).toEqual([A, B]);
  });

  it('without a point it keeps the drawing order', () => {
    const els = [at('1', C, 0, 0), at('2', A, 10, 0)];
    expect(picturesNearestFirst(els, null)).toEqual(liveFileIds(els));
  });
});

describe('BoardPictures.load asks nearest first', () => {
  it('issues the downloads in the order of the distance to the view middle', () => {
    const h = harness({ files: { [A]: file(A), [B]: file(B), [C]: file(C) } });
    const box = (id: string, fileId: string, x: number) => img(id, fileId, { x, y: 0, width: 10, height: 10 });
    h.pictures.load([box('1', A, 2000), box('2', B, 0), box('3', C, 500)], () => false, () => {}, { x: 5, y: 5 });
    expect(h.downloads).toEqual([B, C, A]);
  });
});

describe('openViewCentre (where a board opens, before the canvas has placed its view)', () => {
  const box = (id: string, x: number, y: number, w = 100, h = 100) => ({ id, type: 'rectangle', x, y, width: w, height: h });

  it('with no saved view: the middle of the content, however far from the origin', () => {
    const els = [box('a', 10_000, 20_000), box('b', 12_000, 22_000)];
    expect(openViewCentre(els, null, 1440, 900)).toEqual({ x: 11_050, y: 21_050 });
  });

  it('a saved view that shows an element wins; one that shows nothing falls back to the content', () => {
    const els = [box('a', 0, 0), box('b', 5000, 5000)];
    // scroll -4800,-4800 at zoom 1 over 1440x900: shows b.
    expect(openViewCentre(els, { scrollX: -4800, scrollY: -4800, zoom: 1 }, 1440, 900)).toEqual({ x: 4800 + 720, y: 4800 + 450 });
    expect(openViewCentre(els, { scrollX: -90_000, scrollY: -90_000, zoom: 1 }, 1440, 900)).toEqual({ x: 2550, y: 2550 });
  });

  it('an empty board has no centre; deleted elements do not count', () => {
    expect(openViewCentre([], null, 1440, 900)).toBeNull();
    expect(openViewCentre([{ ...box('a', 0, 0), isDeleted: true }], null, 1440, 900)).toBeNull();
  });
});

describe('board pictures: the small copy far away, the original before anything leaves the board', () => {
  const ORIGINAL = { width: 2400, height: 1200 };
  function sized() {
    const asked: { id: string; size?: string }[] = [];
    const pictures = new BoardPictures({
      upload: async () => {},
      download: async (id, size) => {
        asked.push({ id, size });
        return size === 'small'
          ? { ...file(id, 'image/jpeg', 'c21hbGw='), original: ORIGINAL }
          : file(id, 'image/png', 'b3JpZ2luYWw=');
      },
    });
    pictures.allowSmall(true);
    return { pictures, asked };
  }

  it('asks for no small copy until the board\'s exits are guarded', async () => {
    const h = sized();
    h.pictures.allowSmall(false);
    h.pictures.load([img('1', A)], () => false, () => {});
    await flush();
    expect(h.asked).toEqual([{ id: A, size: undefined }]);
    expect(h.pictures.isSmall(A)).toBe(false);
  });

  it('asks for the small copy, remembers the original size, and a cropped picture comes whole', async () => {
    const h = sized();
    const got: PictureFile[] = [];
    h.pictures.load([img('1', A), img('2', B, { crop: { x: 0, y: 0, width: 10, height: 10 } })], () => false, (f) => got.push(f));
    await flush();
    expect(h.asked).toEqual([{ id: A, size: 'small' }, { id: B, size: undefined }]);
    expect(h.pictures.isSmall(A)).toBe(true);
    expect(h.pictures.originalSize(A)).toEqual(ORIGINAL);
    expect(h.pictures.isSmall(B)).toBe(false);
    expect(croppedFileIds([img('2', B, { crop: {} }), img('3', C, { crop: {}, isDeleted: true })])).toEqual(new Set([B]));
  });

  it('ensureFull fetches each original once, however often it is asked, and puts it on the canvas', async () => {
    const h = sized();
    h.pictures.load([img('1', A)], () => false, () => {});
    await flush();
    const canvas: Record<string, unknown> = { [A]: { id: A, mimeType: 'image/jpeg', dataURL: 'data:image/jpeg;base64,c21hbGw=', created: 7 } };
    await Promise.all([
      h.pictures.ensureFull([A, A], (f) => putOriginal(canvas, f)),
      h.pictures.ensureFull([A], (f) => putOriginal(canvas, f)),
    ]);
    expect(h.asked.filter((a) => a.size === undefined)).toHaveLength(1);
    expect(canvas[A]).toEqual({ id: A, mimeType: 'image/png', dataURL: 'data:image/png;base64,b3JpZ2luYWw=', created: 7 });
    expect(h.pictures.isSmall(A)).toBe(false);
    // Already whole: nothing more is fetched.
    await h.pictures.ensureFull([A], (f) => putOriginal(canvas, f));
    expect(h.asked.filter((a) => a.size === undefined)).toHaveLength(1);
  });

  it('putOriginal is false when the canvas does not hold the picture; the original waits for its load', async () => {
    const h = sized();
    h.pictures.load([img('1', A)], () => false, () => {});
    await flush();
    expect(putOriginal({}, file(A))).toBe(false);
    await h.pictures.ensureFull([A], () => false);
    expect(h.pictures.isSmall(A)).toBe(true);
    // The next load hands over the original that came down, with no new request.
    const before = h.asked.length;
    const got: PictureFile[] = [];
    h.pictures.load([img('1', A)], () => false, (f) => got.push(f));
    await flush();
    expect(h.asked.length).toBe(before);
    expect(got[0]?.original).toBeUndefined();
    expect(h.pictures.isSmall(A)).toBe(false);
  });

  it('a small copy pasted onto another board is stored as its original, never as the copy', async () => {
    const from = sized();
    from.pictures.load([img('1', C)], () => false, () => {});
    await flush();
    const uploads: { id: string; mimeType: string; bytes: number[] }[] = [];
    const to = new BoardPictures({ upload: async (id, bytes, mimeType) => { uploads.push({ id, mimeType, bytes: [...bytes] }); }, download: async () => { throw httpError(404); } });
    // The paste carries the bytes the page held: the small copy.
    to.remember({ [C]: file(C, 'image/jpeg', 'c21hbGw=') });
    expect(await to.uploadPending([img('9', C)])).toEqual([]);
    expect(uploads).toEqual([{ id: C, mimeType: 'image/png', bytes: [...Buffer.from('original')] }]);
  });
});

describe('board pictures: originals, limited and kept whole (round 1 review)', () => {
  const ORIGINAL = { width: 2400, height: 1200 };
  const small = (id: string): PictureFile => ({ ...file(id, 'image/jpeg', 'c21hbGw='), original: ORIGINAL });
  const ids = Array.from({ length: 10 }, (_, i) => String(i).repeat(40));

  it('never fetches more than FULL_AT_ONCE originals at once, and fetches every one', async () => {
    let now = 0; let peak = 0;
    const release: (() => void)[] = [];
    const pictures = new BoardPictures({
      upload: async () => {},
      download: async (id, size) => {
        if (size === 'small') return small(id);
        now += 1; peak = Math.max(peak, now);
        await new Promise<void>((go) => release.push(go));
        now -= 1;
        return file(id);
      },
    });
    pictures.allowSmall(true);
    pictures.load(ids.map((id, i) => img(String(i), id)), () => false, () => {});
    await flush();
    expect(pictures.anySmall(ids)).toBe(true);
    const done = pictures.ensureFull(ids, () => true);
    for (let round = 0; round < 10 && (release.length > 0 || now > 0); round += 1) {
      await flush();
      expect(now).toBeLessThanOrEqual(FULL_AT_ONCE);
      release.splice(0).forEach((go) => go());
    }
    await done;
    expect(peak).toBe(FULL_AT_ONCE);
    expect(pictures.anySmall(ids)).toBe(false);
  });

  it('anySmall is true only for a picture held small', async () => {
    const pictures = new BoardPictures({ upload: async () => {}, download: async (id, size) => (size === 'small' ? small(id) : file(id)) });
    pictures.allowSmall(true);
    pictures.load([img('1', A), img('2', B, { crop: {} })], () => false, () => {});
    await flush();
    expect(pictures.anySmall([B])).toBe(false);
    expect(pictures.anySmall([B, A])).toBe(true);
    expect(pictures.anySmall([])).toBe(false);
  });

  it('a small copy pasted after its original landed is still stored as the original', async () => {
    const C2 = 'd'.repeat(40);
    const from = new BoardPictures({ upload: async () => {}, download: async (id, size) => (size === 'small' ? small(id) : file(id, 'image/png', 'b3JpZ2luYWw=')) });
    from.allowSmall(true);
    from.load([img('1', C2)], () => false, () => {});
    await flush();
    const canvas: Record<string, unknown> = { [C2]: { id: C2, mimeType: 'image/jpeg', dataURL: 'data:image/jpeg;base64,c21hbGw=' } };
    await from.ensureFull([C2], (f) => putOriginal(canvas, f));
    expect(from.isSmall(C2)).toBe(false);
    // The clipboard still holds the small copy taken before the original came down.
    const uploads: { mimeType: string; bytes: number[] }[] = [];
    const to = new BoardPictures({ upload: async (_id, bytes, mimeType) => { uploads.push({ mimeType, bytes: [...bytes] }); }, download: async () => { throw httpError(404); } });
    to.remember({ [C2]: file(C2, 'image/jpeg', 'c21hbGw=') });
    expect(await to.uploadPending([img('9', C2)])).toEqual([]);
    expect(uploads).toEqual([{ mimeType: 'image/png', bytes: [...Buffer.from('original')] }]);
  });

  it('an original that came down first wins over a small copy that lands late', async () => {
    let smallGo: (() => void) | null = null;
    let first = true;
    const pictures = new BoardPictures({
      upload: async () => {},
      download: async (id, size) => {
        if (size !== 'small') return file(id, 'image/png', 'b3JpZ2luYWw=');
        if (first) { first = false; return small(id); }
        await new Promise<void>((go) => { smallGo = go; });
        return small(id);
      },
    });
    pictures.allowSmall(true);
    pictures.load([img('1', A)], () => false, () => {});
    await flush();
    // The canvas lost the picture: it is loaded again (small, slow) ...
    const got: PictureFile[] = [];
    pictures.load([img('1', A)], () => false, (f) => got.push(f));
    await flush();
    // ... and meanwhile its original comes down with nowhere to put it yet.
    await pictures.ensureFull([A], () => false);
    smallGo!();
    await flush(); await flush();
    expect(got).toHaveLength(1);
    expect(got[0]!.original).toBeUndefined();
    expect(got[0]!.mimeType).toBe('image/png');
    expect(pictures.isSmall(A)).toBe(false);
  });
});
