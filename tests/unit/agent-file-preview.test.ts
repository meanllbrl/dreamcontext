/**
 * The Super stage's Images panel loaded slowly (owner 2026-11-29): `/agent/file` sent every
 * picture `no-store`, so each remount downloaded a several-megabyte screenshot again, and the
 * tiles, filmstrip slots and thumbnails asked for the 3600 px original to draw it 120 px wide.
 *
 * Proves: raw files revalidate (ETag, 304 with no body, a new tag when the file changes), and
 * `thumb=<px>` serves a downscaled copy from the preview cache, the original when the picture is
 * already that small, not an image, or the conversion fails.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { deflateSync } from 'node:zlib';
import { randomFillSync } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAgentFile } from '../../src/server/routes/agent-chat.js';
import { etagMatches, fileEtag } from '../../src/server/media.js';
import { imagePreview, previewSizeFor, resetPreviewStateForTests } from '../../src/server/image-preview.js';

function makeRes() {
  let statusCode = 0;
  let headers: Record<string, string | number> = {};
  const chunks: Buffer[] = [];
  const sink = new PassThrough();
  sink.on('data', (c: Buffer) => { chunks.push(Buffer.from(c)); });
  const finished = new Promise<void>((resolve) => { sink.on('finish', () => resolve()); sink.on('close', () => resolve()); });
  const res = Object.assign(sink, {
    setHeader(name: string, value: string) { headers[name] = value; },
    writeHead(code: number, hdrs?: Record<string, string | number>) { statusCode = code; headers = { ...headers, ...(hdrs ?? {}) }; return res; },
  }) as unknown as ServerResponse;
  return {
    res,
    status: () => statusCode,
    header: (name: string) => headers[name],
    raw: () => Buffer.concat(chunks),
    done: () => finished,
  };
}

const req = (url: string, headers: Record<string, string> = {}) => ({ url, headers }) as unknown as IncomingMessage;

/** A real, decodable PNG of `w`×`h` pixels: flat grey, or noise (a file as heavy as a real
 *  screenshot, so a downscaled copy is the smaller one). */
function png(w: number, h: number, noise = false): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const rawRows = Buffer.concat(Array.from({ length: h }, () => {
    const row = Buffer.alloc(1 + w * 3, 0x80);
    if (noise) randomFillSync(row, 1);
    row[0] = 0;
    return row;
  }));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rawRows)), chunk('IEND', Buffer.alloc(0))]);
}

const widthOf = (b: Buffer) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });

let projectRoot: string;
let contextRoot: string;
let home: string;
const oldHome = process.env.HOME;

beforeEach(() => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  projectRoot = join(tmpdir(), `dc-agent-file-preview-${stamp}`);
  contextRoot = join(projectRoot, '_dream_context');
  home = join(projectRoot, 'home');
  mkdirSync(contextRoot, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(projectRoot, 'big.png'), png(1800, 1169, true));
  writeFileSync(join(projectRoot, 'small.png'), png(200, 120));
  writeFileSync(join(projectRoot, 'tall.png'), png(600, 1300, true));
  writeFileSync(join(projectRoot, 'anim.gif'), Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([0x08, 0x07, 0x38, 0x04]), Buffer.alloc(20)]));
  process.env.DREAMCONTEXT_DESKTOP = '1';
  process.env.HOME = home;
  resetPreviewStateForTests();
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
  delete process.env.DREAMCONTEXT_DESKTOP;
  process.env.HOME = oldHome;
});

async function get(url: string, headers: Record<string, string> = {}) {
  const r = makeRes();
  await handleAgentFile(req(url, headers), r.res, {}, contextRoot);
  await r.done();
  return r;
}

describe('raw files revalidate instead of downloading again', () => {
  it('a picture carries no-cache and an ETag; the same tag back is a 304 with no body', async () => {
    const first = await get('/api/agent/file?path=big.png&raw=1');
    expect(first.status()).toBe(200);
    expect(first.header('Cache-Control')).toBe('private, no-cache');
    const tag = String(first.header('ETag'));
    expect(tag).toMatch(/^W\/".+"$/);
    expect(first.raw().length).toBe(statSync(join(projectRoot, 'big.png')).size);

    const again = await get('/api/agent/file?path=big.png&raw=1', { 'if-none-match': tag });
    expect(again.status()).toBe(304);
    expect(again.raw().length).toBe(0);
  });

  it('a file changed in place gets a new tag, so the old bytes are never kept', async () => {
    const tag = String((await get('/api/agent/file?path=small.png&raw=1')).header('ETag'));
    const abs = join(projectRoot, 'small.png');
    writeFileSync(abs, png(201, 120));
    utimesSync(abs, new Date(), new Date(Date.now() + 5000));
    const next = await get('/api/agent/file?path=small.png&raw=1', { 'if-none-match': tag });
    expect(next.status()).toBe(200);
    expect(String(next.header('ETag'))).not.toBe(tag);
  });

  it('etagMatches reads lists, the weak form and *', () => {
    const tag = fileEtag({ size: 10, mtimeMs: 1234.5 });
    expect(etagMatches(undefined, tag)).toBe(false);
    expect(etagMatches(`"x", ${tag}`, tag)).toBe(true);
    expect(etagMatches(tag.replace(/^W\//, ''), tag)).toBe(true);
    expect(etagMatches('*', tag)).toBe(true);
    expect(etagMatches('"other"', tag)).toBe(false);
    expect(fileEtag({ size: 10, mtimeMs: 1234.5 }, 't512')).not.toBe(tag);
  });
});

describe('thumb=<px> serves a downscaled copy', () => {
  it('snaps a request up to the next size, past 2048 the original', () => {
    expect(previewSizeFor(null)).toBeNull();
    expect(previewSizeFor('abc')).toBeNull();
    expect(previewSizeFor('0')).toBeNull();
    expect(previewSizeFor('120')).toBe(256);
    expect(previewSizeFor('512')).toBe(512);
    expect(previewSizeFor('600')).toBe(1024);
    expect(previewSizeFor('2048')).toBe(2048);
    expect(previewSizeFor('4000')).toBeNull();
  });

  it.skipIf(!existsSync('/usr/bin/sips'))('a big PNG comes back with 512 px on its SHORT side, cached, with its own tag', async () => {
    const r = await get('/api/agent/file?path=big.png&raw=1&thumb=512');
    expect(r.status()).toBe(200);
    expect(r.header('Content-Type')).toBe('image/png');
    const { w, h } = widthOf(r.raw());
    expect(w).toBe(789);
    expect(h).toBeGreaterThanOrEqual(512);
    expect(h).toBeLessThanOrEqual(513);
    expect(r.raw().length).toBeLessThan(statSync(join(projectRoot, 'big.png')).size);
    expect(String(r.header('ETag'))).toContain('-t512');
    // The second ask is served from the cache folder under HOME, and revalidates.
    const again = await get('/api/agent/file?path=big.png&raw=1&thumb=512', { 'if-none-match': String(r.header('ETag')) });
    expect(again.status()).toBe(304);
  });

  it.skipIf(!existsSync('/usr/bin/sips'))('a portrait screenshot keeps its short side, so a cover-fit box stays sharp', async () => {
    const r = await get('/api/agent/file?path=tall.png&raw=1&thumb=256');
    const { w, h } = widthOf(r.raw());
    expect(Math.min(w, h)).toBeGreaterThanOrEqual(256);
    expect(w).toBeLessThan(600);
    expect(h).toBeGreaterThan(w);
  });

  it('a picture already that small, a GIF, or a non-picture gets the original', async () => {
    const small = await get('/api/agent/file?path=small.png&raw=1&thumb=512');
    expect(small.raw().length).toBe(statSync(join(projectRoot, 'small.png')).size);
    expect(String(small.header('ETag'))).not.toContain('-t');
    const gif = await get('/api/agent/file?path=anim.gif&raw=1&thumb=256');
    expect(gif.header('Content-Type')).toBe('image/gif');
    expect(String(gif.header('ETag'))).not.toContain('-t');
  });

  it('a failed conversion serves the original; two asks at once convert once; nothing is written beside the file', async () => {
    const abs = join(projectRoot, 'big.png');
    const st = statSync(abs);
    let calls = 0;
    const failing = async () => { calls += 1; throw new Error('sips missing'); };
    expect(await imagePreview(abs, st, 512, { home, exec: failing })).toBeNull();
    expect(calls).toBe(1);
    // A failed conversion is remembered for the run: the next ask serves the original at once.
    expect(await imagePreview(abs, st, 512, { home, exec: failing })).toBeNull();
    expect(calls).toBe(1);

    resetPreviewStateForTests();
    calls = 0;
    const slow = async (_c: string, a: string[]) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      writeFileSync(a[a.length - 1]!, png(512, 333));
    };
    const [a, b] = await Promise.all([
      imagePreview(abs, st, 512, { home, exec: slow }),
      imagePreview(abs, st, 512, { home, exec: slow }),
    ]);
    expect(calls).toBe(1);
    expect(a?.abs).toBe(b?.abs);
    expect(a?.abs.startsWith(join(home, '.dreamcontext', 'cache', 'image-previews'))).toBe(true);
    // A third ask is a cache hit: no conversion at all.
    expect(await imagePreview(abs, st, 512, { home, exec: failing })).not.toBeNull();
    expect(calls).toBe(1);
  });

  it('a copy no smaller than the original, or an animated PNG, keeps the original', async () => {
    const abs = join(projectRoot, 'big.png');
    const st = statSync(abs);
    const heavy = async (_c: string, a: string[]) => { writeFileSync(a[a.length - 1]!, Buffer.alloc(st.size + 1)); };
    expect(await imagePreview(abs, st, 512, { home, exec: heavy })).toBeNull();
    // Remembered past a restart: the converter never runs for it again, a changed file starts over.
    resetPreviewStateForTests();
    let again = 0;
    const count = async (c: string, x: string[]) => { again += 1; await heavy(c, x); };
    expect(await imagePreview(abs, st, 512, { home, exec: count })).toBeNull();
    expect(again).toBe(0);
    expect(await imagePreview(abs, { ...st, mtimeMs: st.mtimeMs + 1000 }, 512, { home, exec: count })).toBeNull();
    expect(again).toBe(1);

    // An APNG: an acTL chunk before the first IDAT.
    const still = png(1800, 1169, true);
    const actl = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL', 'ascii'), Buffer.alloc(8), Buffer.alloc(4)]);
    const apng = Buffer.concat([still.subarray(0, 33), actl, still.subarray(33)]);
    const animated = join(projectRoot, 'anim.png');
    writeFileSync(animated, apng);
    let calls = 0;
    expect(await imagePreview(animated, statSync(animated), 512, { home, exec: async () => { calls += 1; } })).toBeNull();
    expect(calls).toBe(0);
  });

  it('a small picture never runs the converter', async () => {
    const abs = join(projectRoot, 'small.png');
    let calls = 0;
    expect(await imagePreview(abs, statSync(abs), 256, { home, exec: async () => { calls += 1; } })).toBeNull();
    expect(calls).toBe(0);
  });
});
