/**
 * Big videos from the phone are made smaller before they cross the connection (owner
 * 2026-12-13: "telefondan bazen büyük dosyalar iletiyoruz ... anlamsız bir dosya boyutu").
 *
 * What Node can prove: the rules (which videos, what size, what is kept) and that every path
 * that cannot compress resolves null, so the composer sends the original. The real encode is
 * WebCodecs on the phone, measured in the browser proof.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  shouldCompressVideo, videoTargetSize, keepCompressed, mp4Name, compressPhoneVideo, compressPhoneVideoQueued, videoBitrateFor, encodeTooSlow, PHONE_VIDEO_SLOW_PROBE_MS,
  PHONE_VIDEO_MIN_BYTES, PHONE_VIDEO_MAX_EDGE, PHONE_VIDEO_BITRATE, PHONE_VIDEO_MIN_BITRATE, PHONE_VIDEO_AUDIO_BITRATE, PHONE_VIDEO_MAX_OUT_BYTES,
} from '../../dashboard/src/lib/phoneVideo.js';

/** A mediabunny that can hang where a real phone's encoder might. */
const mb = vi.hoisted(() => ({ stall: 'none' as 'none' | 'probe' | 'execute', cancelled: 0 }));
vi.mock('../../dashboard/node_modules/mediabunny/dist/modules/src/index.js', () => {
  const never = () => new Promise<never>(() => {});
  return {
    canEncodeVideo: () => (mb.stall === 'probe' ? never() : Promise.resolve(true)),
    canEncodeAudio: () => Promise.resolve(true),
    ALL_FORMATS: [],
    BlobSource: class {},
    BufferTarget: class { buffer = null; },
    Mp4OutputFormat: class {},
    Output: class {},
    Input: class {
      dispose() {}
      getPrimaryVideoTrack() { return Promise.resolve({ displayWidth: 3840, displayHeight: 2160 }); }
      getPrimaryAudioTrack() { return Promise.resolve(null); }
      getDurationFromMetadata() { return Promise.resolve(30); }
      computeDuration() { return Promise.resolve(30); }
    },
    Conversion: {
      init: () => Promise.resolve({
        isValid: true,
        discardedTracks: [],
        execute: never,
        cancel: () => { mb.cancelled += 1; return never(); },
      }),
    },
  };
});
import { PHONE_PHOTO_QUALITY } from '../../dashboard/src/lib/phonePhoto.js';

describe('which videos are made smaller', () => {
  it('only those over 20 MB', () => {
    expect(shouldCompressVideo(PHONE_VIDEO_MIN_BYTES)).toBe(false);
    expect(shouldCompressVideo(PHONE_VIDEO_MIN_BYTES + 1)).toBe(true);
    expect(shouldCompressVideo(3 * 1024 * 1024)).toBe(false);
  });
});

describe('the output size', () => {
  it('fits 4K into 1080p, both orientations, edges even', () => {
    expect(videoTargetSize(3840, 2160)).toEqual({ w: 1920, h: 1080 });
    expect(videoTargetSize(2160, 3840)).toEqual({ w: 1080, h: 1920 });
    const odd = videoTargetSize(4032, 3023);
    expect(Math.max(odd.w, odd.h)).toBeLessThanOrEqual(PHONE_VIDEO_MAX_EDGE);
    expect(odd.w % 2).toBe(0);
    expect(odd.h % 2).toBe(0);
  });

  it('never enlarges a small video', () => {
    expect(videoTargetSize(1280, 720)).toEqual({ w: 1280, h: 720 });
  });

  it('a size it cannot read is no size', () => {
    expect(videoTargetSize(0, 1080)).toEqual({ w: 0, h: 0 });
  });
});

describe('what is kept', () => {
  it('only a clearly smaller, non-empty result', () => {
    expect(keepCompressed(100, 50)).toBe(true);
    expect(keepCompressed(100, 80)).toBe(true);
    expect(keepCompressed(100, 95)).toBe(false);
    expect(keepCompressed(100, 0)).toBe(false);
  });

  it('is sent as an .mp4 under its own name', () => {
    expect(mp4Name('IMG_4211.MOV')).toBe('IMG_4211.mp4');
    expect(mp4Name('')).toBe('video.mp4');
  });
});

describe('a phone that cannot compress sends the original', () => {
  it('a small video is never touched', async () => {
    const f = new File([new Uint8Array(1024)], 'a.mov', { type: 'video/quicktime' });
    expect(await compressPhoneVideo(f)).toBeNull();
  });

  it('no VideoEncoder (Node, an older iPhone): null, never a throw', async () => {
    const big = { size: PHONE_VIDEO_MIN_BYTES + 1, name: 'big.mov', type: 'video/quicktime' } as File;
    expect((globalThis as { VideoEncoder?: unknown }).VideoEncoder).toBeUndefined();
    expect(await compressPhoneVideo(big)).toBeNull();
  });
});

describe('the memory budget', () => {
  it('a short clip gets the full bitrate', () => {
    expect(videoBitrateFor(60)).toBe(PHONE_VIDEO_BITRATE);
  });

  it('a longer clip gets less, so the result stays within the budget', () => {
    const b = videoBitrateFor(300)!;
    expect(b).toBeLessThan(PHONE_VIDEO_BITRATE);
    expect(b).toBeGreaterThanOrEqual(PHONE_VIDEO_MIN_BITRATE);
    expect(((b + PHONE_VIDEO_AUDIO_BITRATE) * 300) / 8).toBeLessThanOrEqual(PHONE_VIDEO_MAX_OUT_BYTES);
  });

  it('a clip too long for the floor, or of unknown length, goes as it is', () => {
    expect(videoBitrateFor(3600)).toBeNull();
    expect(videoBitrateFor(null)).toBeNull();
    expect(videoBitrateFor(0)).toBeNull();
    expect(videoBitrateFor(Number.NaN)).toBeNull();
  });
});

describe('a slow encode gives up early', () => {
  it('trusts the progress only after the probe time', () => {
    expect(encodeTooSlow(PHONE_VIDEO_SLOW_PROBE_MS - 1, 0.01, 1000)).toBe(false);
  });

  it('gives up when the projected rest is past the deadline', () => {
    // 10 s for 5 %: 190 s still to go, with 170 s left.
    expect(encodeTooSlow(10_000, 0.05, 170_000)).toBe(true);
    // 10 s for 20 %: 40 s to go, with 170 s left.
    expect(encodeTooSlow(10_000, 0.2, 170_000)).toBe(false);
  });

  it('no progress yet, or done, never counts as slow', () => {
    expect(encodeTooSlow(20_000, 0, 1)).toBe(false);
    expect(encodeTooSlow(20_000, 1, 1)).toBe(false);
  });
});

describe('the time cap bounds the whole job', () => {
  const big = { size: PHONE_VIDEO_MIN_BYTES + 1, name: 'big.mov', type: 'video/quicktime' } as File;
  beforeEach(() => { (globalThis as { VideoEncoder?: unknown }).VideoEncoder = class {}; });
  afterEach(() => { delete (globalThis as { VideoEncoder?: unknown }).VideoEncoder; mb.stall = 'none'; });

  it('a stall before the encode (the codec check) still resolves null at the cap', async () => {
    mb.stall = 'probe';
    const t0 = Date.now();
    expect(await compressPhoneVideo(big, { timeCapMs: 60 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('an encode whose cancel also stalls still resolves null at the cap, and was asked to cancel', async () => {
    mb.stall = 'execute';
    mb.cancelled = 0;
    expect(await compressPhoneVideo(big, { timeCapMs: 60 })).toBeNull();
    expect(mb.cancelled).toBe(1);
  });

  it('a chip removed before its turn is never encoded', async () => {
    mb.stall = 'probe';
    const t0 = Date.now();
    expect(await compressPhoneVideo(big, { wanted: () => false, timeCapMs: 5000 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(100);
  });

  it('the queue moves on after a stalled job', async () => {
    mb.stall = 'probe';
    expect(await compressPhoneVideoQueued(big, { timeCapMs: 40 })).toBeNull();
    expect(await compressPhoneVideoQueued(big, { timeCapMs: 40 })).toBeNull();
  });
});

describe('the composer', () => {
  const src = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/Composer.tsx'), 'utf8');

  it('compresses a big video BEFORE its upload, and falls back to the original', () => {
    const branch = src.slice(src.indexOf('const big = kind === \'video\''), src.indexOf('const name = jpegName('));
    expect(branch).toContain('compressPhoneVideoQueued(file, ');
    expect(branch).toContain('{ body: file, name }');
    expect(branch.indexOf('compressPhoneVideoQueued')).toBeLessThan(branch.indexOf('uploadAgentFileOutcome'));
    // The resumable, wait-for-the-Mac path is kept.
    expect(branch).toContain('sendWhenReached(id');
    expect(branch).toContain('resume');
  });

  it('keeps the size before as its own field, drawn in every chip state', () => {
    expect(src).toContain('sizeBefore: file.size');
    const layer = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/ComposerRefLayer.tsx'), 'utf8');
    const at = layer.indexOf('data-testid="phone-file-size"');
    const line = layer.slice(layer.lastIndexOf('\n', at), layer.indexOf('\n', at));
    expect(line).toContain('att.sizeBefore');
    expect(line).not.toContain('att.uploading');
  });

  it('a chip removed while its video was made smaller is never uploaded', () => {
    const branch = src.slice(src.indexOf('const big = kind === \'video\''), src.indexOf('const name = jpegName('));
    expect(branch).toContain('wanted: () => attachmentStaged(convId, id)');
    expect(branch).toMatch(/!attachmentStaged\(convId, id\) \? null/);
  });

  it('loads mediabunny only when a big video is picked', () => {
    const lib = readFileSync(join(__dirname, '../../dashboard/src/lib/phoneVideo.ts'), 'utf8');
    expect(lib).toContain("await import('mediabunny')");
    expect(lib).not.toMatch(/^import .*from 'mediabunny'/m);
  });
});

describe('photos', () => {
  it('are re-encoded at quality 0.82', () => {
    expect(PHONE_PHOTO_QUALITY).toBe(0.82);
  });
});
