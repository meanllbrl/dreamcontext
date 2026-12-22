/**
 * A video picked on the hands-free phone, made smaller before it crosses the connection (owner
 * 2026-12-13: "telefondan bazen büyük dosyalar iletiyoruz ... iPhone'larda çok ciddi dosya
 * boyutları oluyor ... anlamsız bir dosya boyutu").
 *
 * An iPhone films 4K HEVC at ~40-60 MB a minute. The agent never needs that: the video is
 * re-encoded ON THE PHONE (WebCodecs, through mediabunny) to an MP4 of H.264 at most
 * {@link PHONE_VIDEO_MAX_EDGE} px on its long edge (1080p) at up to {@link PHONE_VIDEO_BITRATE}
 * bps, with AAC sound. On the phone, not on the Mac: what the owner waits for is the SENDING, and
 * only fewer bytes make that faster.
 *
 * BOUNDED, both ways (end review 2026-12-13):
 * - TIME: {@link PHONE_VIDEO_TIME_CAP_MS} covers the whole job, from loading the library to the
 *   finished file. When it runs out the original goes at once; the encode is cancelled in the
 *   background and never awaited (a stalled encoder also stalls its own cancel).
 * - MEMORY: the result is held in memory (one buffer, then the Blob), so it is never planned past
 *   {@link PHONE_VIDEO_MAX_OUT_BYTES}: a longer clip gets a lower bitrate, and one that would need
 *   less than {@link PHONE_VIDEO_MIN_BITRATE} goes as it is.
 *
 * Never at the cost of the video: below {@link PHONE_VIDEO_MIN_BYTES} it goes as it is; a phone
 * without `VideoEncoder`, a codec it cannot encode, a track that would be dropped (a video whose
 * sound cannot be kept goes as it is, never mute), a failure, the time cap, a chip removed
 * meanwhile, or a result not clearly smaller all resolve null, and the original is sent as it
 * always was.
 *
 * mediabunny is imported dynamically, so the library loads only when a big video is picked.
 */

import { fitWithin } from './phonePhoto';

/** Smaller than this goes as it is: the encode would cost more time than the bytes it saves. */
export const PHONE_VIDEO_MIN_BYTES = 20 * 1024 * 1024;
/** 1080p: 1920 on the long edge. */
export const PHONE_VIDEO_MAX_EDGE = 1920;
export const PHONE_VIDEO_BITRATE = 5_000_000;
/** Below this a 1080p picture breaks up: the original goes instead. */
export const PHONE_VIDEO_MIN_BITRATE = 1_500_000;
export const PHONE_VIDEO_AUDIO_BITRATE = 128_000;
/** The largest result planned in memory (a ~2.6 min clip at the full bitrate, ~8 min at the floor). */
export const PHONE_VIDEO_MAX_OUT_BYTES = 100 * 1024 * 1024;
/** The whole job is given up past this, and the original goes. */
export const PHONE_VIDEO_TIME_CAP_MS = 3 * 60_000;
/** How long the encode runs before its progress is trusted to say whether it can finish in time. */
export const PHONE_VIDEO_SLOW_PROBE_MS = 8_000;
/** Kept only when at most this share of the original: a few percent is not worth a re-encode. */
export const PHONE_VIDEO_KEEP_RATIO = 0.8;

/** Pure: is this video worth making smaller? */
export function shouldCompressVideo(bytes: number): boolean {
  return bytes > PHONE_VIDEO_MIN_BYTES;
}

/** Pure: the output size for a `w`×`h` video, within 1080p, never enlarged, both edges even (H.264). */
export function videoTargetSize(w: number, h: number): { w: number; h: number } {
  const fit = fitWithin(w, h, PHONE_VIDEO_MAX_EDGE);
  if (!fit.w || !fit.h) return fit;
  const even = (n: number) => Math.max(2, n - (n % 2));
  return { w: even(fit.w), h: even(fit.h) };
}

/** Pure: the video bitrate for a clip of `seconds` so the result stays within the memory budget,
 *  or null when that would be below the floor (or the length is unknown): the original goes. */
export function videoBitrateFor(seconds: number | null): number | null {
  if (seconds === null || !(seconds > 0) || !Number.isFinite(seconds)) return null;
  const budget = (PHONE_VIDEO_MAX_OUT_BYTES * 8) / seconds - PHONE_VIDEO_AUDIO_BITRATE;
  const bitrate = Math.min(PHONE_VIDEO_BITRATE, Math.floor(budget));
  return bitrate >= PHONE_VIDEO_MIN_BITRATE ? bitrate : null;
}

/** Pure: will an encode that took `spentMs` to reach `progress` (0..1) miss its deadline `leftMs`
 *  away? Measured 2026-12-13 on the iPhone 17 Simulator: a 20 s 4K clip took 78 s, so a long clip on
 *  a slow phone would spend the whole cap and THEN send the original: it gives up early instead. */
export function encodeTooSlow(spentMs: number, progress: number, leftMs: number): boolean {
  if (spentMs < PHONE_VIDEO_SLOW_PROBE_MS || !(progress > 0) || progress >= 1) return false;
  return (spentMs * (1 - progress)) / progress > leftMs;
}

/** Pure: keep the re-encoded file? Only when clearly smaller and not empty. */
export function keepCompressed(before: number, after: number): boolean {
  return after > 0 && after <= before * PHONE_VIDEO_KEEP_RATIO;
}

/** The name the smaller video is sent under. */
export function mp4Name(name: string): string {
  const base = (name || 'video').replace(/\.[^./]+$/, '') || 'video';
  return `${base}.mp4`;
}

export interface CompressedVideo { blob: Blob; name: string }
export interface CompressOptions {
  timeCapMs?: number;
  /** Still wanted (the chip is still in the box)? Asked before the job starts and as it runs. */
  wanted?: () => boolean;
}

/** {@link compressPhoneVideo}, ONE AT A TIME: two 4K decodes at once is what gets a phone tab ended. */
let chain: Promise<unknown> = Promise.resolve();
export function compressPhoneVideoQueued(file: File, opts: CompressOptions = {}): Promise<CompressedVideo | null> {
  const job = () => compressPhoneVideo(file, opts);
  const run = chain.then(job, job);
  chain = run.catch(() => null);
  return run;
}

/** The smaller video, or null: the caller then sends the original. Never throws, never outlives its cap. */
export function compressPhoneVideo(file: File, opts: CompressOptions = {}): Promise<CompressedVideo | null> {
  if (!shouldCompressVideo(file.size)) return Promise.resolve(null);
  if (typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder === 'undefined') return Promise.resolve(null);
  if (opts.wanted && !opts.wanted()) return Promise.resolve(null);

  let cancel: (() => void) | null = null;
  let over = false;
  return new Promise<CompressedVideo | null>((resolve) => {
    const finish = (v: CompressedVideo | null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (!v) { try { cancel?.(); } catch { /* already over */ } }
      resolve(v);
    };
    const cap = opts.timeCapMs ?? PHONE_VIDEO_TIME_CAP_MS;
    const deadline = Date.now() + cap;
    const timer = setTimeout(() => finish(null), cap);
    // A chip removed meanwhile frees the queue for the next one.
    const poll = opts.wanted ? setInterval(() => { if (opts.wanted && !opts.wanted()) finish(null); }, 1000) : undefined;
    encode(file, deadline, (c) => { cancel = c; if (over) c(); }, () => finish(null)).then(finish, () => finish(null));
  });
}

/** The encode itself. `onCancel` hands over how to stop it (never awaited); `giveUp` sends the
 *  original at once when the progress says the deadline cannot be met. */
async function encode(file: File, deadline: number, onCancel: (cancel: () => void) => void, giveUp: () => void): Promise<CompressedVideo | null> {
  let input: { dispose(): void } | null = null;
  try {
    const mb = await import('mediabunny');
    if (!(await mb.canEncodeVideo('avc'))) return null;
    const src = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    input = src;
    const video = await src.getPrimaryVideoTrack();
    if (!video) return null;
    const hasAudio = !!(await src.getPrimaryAudioTrack());
    if (hasAudio && !(await mb.canEncodeAudio('aac'))) return null;
    const size = videoTargetSize(video.displayWidth, video.displayHeight);
    if (!size.w || !size.h) return null;
    const bitrate = videoBitrateFor(await src.getDurationFromMetadata().catch(() => null) ?? await src.computeDuration());
    if (bitrate === null) return null;

    const target = new mb.BufferTarget();
    // No fast start: 'in-memory' would hold every packet a second time until the end.
    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: false }), target });
    const conversion = await mb.Conversion.init({
      input: src,
      output,
      tracks: 'primary',
      video: { codec: 'avc', width: size.w, height: size.h, fit: 'contain', bitrate, forceTranscode: true },
      audio: { codec: 'aac', bitrate: PHONE_VIDEO_AUDIO_BITRATE },
      showWarnings: false,
    });
    // A track it would drop (the sound, most of all) means a worse video than the original.
    if (!conversion.isValid || conversion.discardedTracks.length > 0) return null;
    onCancel(() => { void conversion.cancel().catch(() => {}); });
    const started = Date.now();
    conversion.onProgress = (progress) => {
      if (encodeTooSlow(Date.now() - started, progress, deadline - Date.now())) giveUp();
    };
    await conversion.execute();
    const buf = target.buffer;
    if (!buf || !keepCompressed(file.size, buf.byteLength)) return null;
    return { blob: new Blob([buf], { type: 'video/mp4' }), name: mp4Name(file.name) };
  } catch {
    return null;
  } finally {
    try { input?.dispose(); } catch { /* already gone */ }
  }
}
