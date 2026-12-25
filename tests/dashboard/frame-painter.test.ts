import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFramePainter, drawScale } from '../../dashboard/src/components/sleepy/super/framePainter.js';

/**
 * A live browser picture is decoded off the main thread, drawn into one canvas and let go; while
 * one decodes, newer frames replace the waiting one (latest wins).
 */

interface FakeBitmap { data: string; width: number; height: number; close(): void }

function fakeCanvas() {
  const drawn: string[] = [];
  let sized = 0;
  let w = 300;
  const el = {
    get width() { return w; }, set width(v: number) { w = v; sized++; },
    height: 150, dataset: {} as Record<string, string>, style: { aspectRatio: '' },
    getContext: () => ({ drawImage: (b: FakeBitmap) => { drawn.push(b.data); } }),
  };
  return { el: el as unknown as HTMLCanvasElement, drawn, sized: () => sized };
}

function harness() {
  const open = new Set<FakeBitmap>();
  const decodes: Array<{ data: string; done: (w?: number, h?: number) => void; fail: () => void }> = [];
  const painter = createFramePainter({
    decode: (data) => new Promise<ImageBitmap>((resolve, reject) => {
      decodes.push({
        data,
        done: (width = 800, height = 500) => {
          const b: FakeBitmap = { data, width, height, close: () => { open.delete(b); } };
          open.add(b);
          resolve(b as unknown as ImageBitmap);
        },
        fail: () => reject(new Error('bad')),
      });
    }),
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { painter, decodes, open, tick, canvas: fakeCanvas() };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('framePainter', () => {
  it('draws a picture once it is decoded, at its own size, and closes it', async () => {
    const h = harness();
    h.painter.attach(h.canvas.el);
    h.painter.paint('a');
    await h.tick();
    expect(h.canvas.el.dataset.frame).toBeUndefined();
    h.decodes[0].done();
    await h.tick();
    expect(h.canvas.drawn).toEqual(['a']);
    expect([h.canvas.el.width, h.canvas.el.height]).toEqual([800, 500]);
    expect(h.canvas.el.dataset.frame).toBe('1');
    expect(h.open.size).toBe(0);
  });

  it('keeps nothing of the pictures it drew, however many', async () => {
    const h = harness();
    h.painter.attach(h.canvas.el);
    for (let i = 0; i < 200; i++) {
      h.painter.paint(`f${i}`);
      await h.tick();
      h.decodes[i].done();
      await h.tick();
      expect(h.open.size).toBe(0);
    }
    expect(h.canvas.drawn).toHaveLength(200);
    // The canvas is sized once: setting a size again would clear it between frames.
    expect(h.canvas.sized()).toBe(1);
  });

  it('drops frames that came while one decoded: the newest paints next', async () => {
    const h = harness();
    h.painter.attach(h.canvas.el);
    h.painter.paint('a');
    await h.tick();
    h.painter.paint('b');
    h.painter.paint('c');
    h.decodes[0].done();
    await h.tick();
    expect(h.decodes.map((d) => d.data)).toEqual(['a', 'c']);
    h.decodes[1].done();
    await h.tick();
    expect(h.canvas.drawn).toEqual(['a', 'c']);
  });

  it('skips a frame that fails to decode', async () => {
    const h = harness();
    h.painter.attach(h.canvas.el);
    h.painter.paint('bad');
    await h.tick();
    h.decodes[0].fail();
    await h.tick();
    expect(h.canvas.drawn).toEqual([]);
    h.painter.paint('ok');
    await h.tick();
    h.decodes[1].done();
    await h.tick();
    expect(h.canvas.drawn).toEqual(['ok']);
  });

  it('a canvas attached later gets the last picture; dispose blanks it and stops', async () => {
    const h = harness();
    h.painter.paint('a');
    h.painter.paint('b');
    await h.tick();
    expect(h.decodes).toHaveLength(0);
    h.painter.attach(h.canvas.el);
    h.decodes[0].done();
    await h.tick();
    expect(h.canvas.drawn).toEqual(['b']);
    const second = fakeCanvas();
    h.painter.attach(null);
    h.painter.attach(second.el);
    h.decodes[1].done();
    await h.tick();
    expect(second.drawn).toEqual(['b']);
    h.painter.dispose();
    expect(second.el.dataset.frame).toBeUndefined();
    expect(second.el.width).toBe(0);
    h.painter.paint('c');
    await h.tick();
    expect(h.decodes).toHaveLength(2);
  });

  it('a picture still decoding at dispose is closed, never drawn', async () => {
    const h = harness();
    h.painter.attach(h.canvas.el);
    h.painter.paint('a');
    await h.tick();
    h.painter.dispose();
    h.decodes[0].done();
    await h.tick();
    expect(h.canvas.drawn).toEqual([]);
    expect(h.open.size).toBe(0);
  });

  it('a frame shown much smaller is drawn at the size shown; a near or bigger view keeps its own size', () => {
    const page = { width: 1280, height: 800 };
    expect(drawScale(page, { width: 320, height: 320 })).toBe(0.4); // a 1:1 tile, cropped: covers its taller side
    expect(drawScale(page, { width: 1200, height: 750 })).toBe(1);
    expect(drawScale(page, { width: 2560, height: 1600 })).toBe(1);
    expect(drawScale(page, null)).toBe(1);
    expect(drawScale(page, { width: 0, height: 0 })).toBe(1);
  });

  it('a narrowed panel whose height follows its width draws once for the new size, then rests', async () => {
    let seen: (() => void) | null = null;
    const h = harness();
    const el = h.canvas.el;
    let css = 1280;
    /** The browser's part: `width:100%; height:auto`, a set aspect-ratio before the canvas's own. */
    const box = () => {
      const [w, t] = el.style.aspectRatio ? el.style.aspectRatio.split(' / ').map(Number) : [el.width, el.height];
      return { width: css, height: (css * t) / w };
    };
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal('ResizeObserver', class {
      constructor(fn: (e: unknown[]) => void) { seen = () => fn([{ contentRect: box() }]); }
      observe() {}
      disconnect() {}
    });
    const settle = async () => {
      let last = '';
      for (let i = 0; i < 30; i++) {
        if (JSON.stringify(box()) !== last) { last = JSON.stringify(box()); seen!(); }
        await h.tick();
        h.decodes.splice(0).forEach((d) => d.done(1280, 800));
        await h.tick();
      }
    };
    h.painter.attach(el);
    h.painter.paint('a');
    await settle();
    expect(h.canvas.drawn).toHaveLength(1);
    css = 401;
    await settle();
    expect([el.width, el.height]).toEqual([401, 251]);
    expect(h.canvas.drawn).toHaveLength(2);
    // Widened again, the still picture comes back sharp.
    css = 1280;
    await settle();
    expect([el.width, el.height]).toEqual([1280, 800]);
    expect(h.canvas.drawn).toHaveLength(3);
  });

  // WebKit keeps every address an <img> was given (417 MB after 1,200 frames, 2026-12-24).
  it('no live view hands its frames to an <img>', () => {
    for (const f of ['chat/BrowserLive.tsx', 'super/BrowserCard.tsx', 'super/PanelBrowser.tsx']) {
      expect(readFileSync(join(process.cwd(), 'dashboard/src/components/sleepy', f), 'utf-8'), f).not.toMatch(/<img\b/);
    }
  });
});
