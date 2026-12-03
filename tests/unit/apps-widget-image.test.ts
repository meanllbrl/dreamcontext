/**
 * Widget images (widget-coklu-gorsel D13, AC7, G4, G5): magic bytes, macOS `sips` to a JPEG of at
 * most 50 KB stored by the hash of its source, the stored-path check, and prune.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { imageKind, pruneWidgetImages, sourceSha16, storedImagePath, storeWidgetImage } from '../../src/server/apps/widget-image.js';
import { widgetImgDir } from '../../src/lib/apps/widget/store.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-wimg-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A noisy RGB PNG (noise barely compresses, so 900x800 is about 2 MB). */
function noisyPng(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.concat([Buffer.from([0]), randomBytes(w * 3)]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

describe('widget images', () => {
  it('knows an image only by its first bytes', () => {
    expect(imageKind(noisyPng(2, 2))).toBe('png');
    expect(imageKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(imageKind(Buffer.from('RIFF0000WEBPVP8 ', 'latin1'))).toBe('webp');
    expect(imageKind(Buffer.from('\0\0\0\x18ftypheic', 'latin1'))).toBe('heic');
    expect(imageKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });

  it('refuses what is not an image before any conversion', async () => {
    let ran = false;
    const r = await storeWidgetImage(home, Buffer.from('<html>'), async () => { ran = true; return true; });
    expect(r).toEqual({ ok: false, code: 'not_an_image' });
    expect(ran).toBe(false);
  });

  it.runIf(process.platform === 'darwin' && existsSync('/usr/bin/sips'))('AC7: a 2 MB PNG becomes a JPEG of at most 50 KB, 0600 in a 0700 folder, named by its source hash, converted once', async () => {
    const png = noisyPng(900, 800);
    expect(png.length).toBeGreaterThan(2_000_000);
    const r = await storeWidgetImage(home, png);
    if (!r.ok) throw new Error(r.code);
    expect(r.src).toBe(`${sourceSha16(png)}.jpg`);
    const p = join(widgetImgDir(home), r.src);
    const bytes = readFileSync(p);
    expect(bytes.length).toBeLessThanOrEqual(50 * 1024);
    expect(imageKind(bytes)).toBe('jpeg');
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(statSync(widgetImgDir(home)).mode & 0o777).toBe(0o700);
    // The same bytes again: no conversion.
    let ran = false;
    const again = await storeWidgetImage(home, png, async () => { ran = true; return false; });
    expect(again).toMatchObject({ ok: true, src: r.src });
    expect(ran).toBe(false);
  }, 60_000);

  it('a source too large on a side is refused before conversion', async () => {
    let ran = false;
    const r = await storeWidgetImage(home, noisyPng(2, 2), async () => { ran = true; return true; }, async () => ({ w: 20_000, h: 10 }));
    expect(r).toEqual({ ok: false, code: 'too_large' });
    expect(ran).toBe(false);
  });

  it('a stored path is a plain file inside the folder; a symlink or a bad name is not', () => {
    const dir = widgetImgDir(home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'aaaaaaaaaaaaaaaa.jpg'), 'x');
    writeFileSync(join(home, 'secret'), 's');
    symlinkSync(join(home, 'secret'), join(dir, 'bbbbbbbbbbbbbbbb.jpg'));
    expect(storedImagePath(home, 'aaaaaaaaaaaaaaaa.jpg')).toBeTruthy();
    expect(storedImagePath(home, 'bbbbbbbbbbbbbbbb.jpg')).toBeNull();
    expect(storedImagePath(home, '../secret')).toBeNull();
    expect(storedImagePath(home, 'AAAAAAAAAAAAAAAA.jpg')).toBeNull();
  });

  it('a symlinked image folder is refused', async () => {
    mkdirSync(join(home, '.dreamcontext', 'widgets'), { recursive: true });
    mkdirSync(join(home, 'elsewhere'));
    symlinkSync(join(home, 'elsewhere'), widgetImgDir(home));
    expect(lstatSync(widgetImgDir(home)).isSymbolicLink()).toBe(true);
    expect(await storeWidgetImage(home, noisyPng(2, 2), async () => true, async () => ({ w: 2, h: 2 })).catch(() => ({ ok: false, code: 'refused' }))).toMatchObject({ ok: false });
  });

  it('prune deletes only image names nobody keeps', () => {
    const dir = widgetImgDir(home);
    mkdirSync(dir, { recursive: true });
    for (const f of ['aaaaaaaaaaaaaaaa.jpg', 'bbbbbbbbbbbbbbbb.jpg', 'notes.txt']) writeFileSync(join(dir, f), 'x');
    expect(pruneWidgetImages(home, new Set(['aaaaaaaaaaaaaaaa.jpg']))).toBe(1);
    expect(existsSync(join(dir, 'aaaaaaaaaaaaaaaa.jpg'))).toBe(true);
    expect(existsSync(join(dir, 'bbbbbbbbbbbbbbbb.jpg'))).toBe(false);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
  });
});
