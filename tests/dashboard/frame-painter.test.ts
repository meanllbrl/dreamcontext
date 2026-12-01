import { describe, expect, it } from 'vitest';
import { createFramePainter } from '../../dashboard/src/components/sleepy/super/framePainter.js';

/**
 * The panel browser's picture is decoded off the main thread and only a decoded picture is
 * swapped in; while one decodes, newer frames replace the waiting one (latest wins).
 */

function harness() {
  let n = 0;
  const live = new Set<string>();
  const decodes: Array<{ url: string; done: () => void; fail: () => void }> = [];
  const painter = createFramePainter({
    toBlob: async (data) => ({ data }) as unknown as Blob,
    createUrl: (b) => { const u = `blob:${(b as unknown as { data: string }).data}#${n++}`; live.add(u); return u; },
    revokeUrl: (u) => { live.delete(u); },
    decode: (url) => new Promise<void>((resolve, reject) => { decodes.push({ url, done: resolve, fail: () => reject(new Error('bad')) }); }),
  });
  const img = { src: '', removeAttribute(name: string) { if (name === 'src') this.src = ''; } } as unknown as HTMLImageElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { painter, img, decodes, live, tick };
}

describe('framePainter', () => {
  it('swaps in a picture only once it is decoded', async () => {
    const h = harness();
    h.painter.attach(h.img);
    h.painter.paint('a');
    await h.tick();
    expect(h.img.src).toBe('');
    h.decodes[0].done();
    await h.tick();
    expect(h.img.src).toMatch(/^blob:a#/);
  });

  it('drops frames that came while one decoded: the newest paints next', async () => {
    const h = harness();
    h.painter.attach(h.img);
    h.painter.paint('a');
    await h.tick();
    h.painter.paint('b');
    h.painter.paint('c');
    h.decodes[0].done();
    await h.tick();
    expect(h.decodes.map((d) => d.url.split('#')[0])).toEqual(['blob:a', 'blob:c']);
    h.decodes[1].done();
    await h.tick();
    expect(h.img.src).toMatch(/^blob:c#/);
    // Only the shown picture's URL stays alive.
    expect([...h.live]).toEqual([h.img.src]);
  });

  it('skips a frame that fails to decode and frees its URL', async () => {
    const h = harness();
    h.painter.attach(h.img);
    h.painter.paint('bad');
    await h.tick();
    h.decodes[0].fail();
    await h.tick();
    expect(h.img.src).toBe('');
    expect(h.live.size).toBe(0);
    h.painter.paint('ok');
    await h.tick();
    h.decodes[1].done();
    await h.tick();
    expect(h.img.src).toMatch(/^blob:ok#/);
  });

  it('an img attached later gets the last picture; dispose frees it', async () => {
    const h = harness();
    h.painter.paint('a');
    await h.tick();
    h.decodes[0].done();
    await h.tick();
    h.painter.attach(h.img);
    expect(h.img.src).toMatch(/^blob:a#/);
    h.painter.dispose();
    expect(h.live.size).toBe(0);
    // The img no longer shows (nor maps clicks onto) the disposed browser's picture.
    expect(h.img.src).toBe('');
    h.painter.paint('b');
    await h.tick();
    expect(h.decodes).toHaveLength(1);
  });
});
