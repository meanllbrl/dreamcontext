/**
 * Stills from a Studio asset (plan studio-video C6, C2, build notes): one frame of a video at a
 * second, the four-frame index strip of a video, a region crop, and a shrunk copy of an image. Each
 * is ONE ffmpeg call with a fixed argument array (no shell), `-nostdin` and
 * `-protocol_whitelist file`, so a file name can never become a URL or a pipe.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { findFfmpeg } from '../voice/transcribe.js';

export const FFMPEG_TIMEOUT_MS = 60_000;
const BASE = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file'];

export class FramesError extends Error {}

function bin(): string {
  const b = process.env.DREAMCONTEXT_FFMPEG_BIN || findFfmpeg();
  if (!b) throw new FramesError('ffmpeg is not installed (brew install ffmpeg)');
  return b;
}

function run(args: string[]): void {
  try {
    execFileSync(bin(), args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: FFMPEG_TIMEOUT_MS });
  } catch (e) {
    const err = e as { stderr?: Buffer; message: string };
    throw new FramesError(`ffmpeg failed: ${(err.stderr?.toString() || err.message).trim().split('\n').slice(-2).join(' ')}`);
  }
}

function need(abs: string): void {
  if (!isAbsolute(abs)) throw new FramesError('a frame source must be an absolute path');
}

export interface Probe { durationMs: number | null; width: number | null; height: number | null }

/** Duration and pixel size from ffmpeg's own header read (`ffmpeg -i`, no output). */
export function probe(abs: string): Probe {
  need(abs);
  let text = '';
  try {
    execFileSync(bin(), ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file', '-i', abs], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000 });
  } catch (e) {
    text = ((e as { stderr?: Buffer }).stderr ?? Buffer.alloc(0)).toString();
  }
  return parseProbe(text);
}

/** The duration and the first video stream's size from ffmpeg's banner. */
export function parseProbe(text: string): Probe {
  const d = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  const durationMs = d ? Math.round(((Number(d[1]) * 60 + Number(d[2])) * 60 + Number(d[3])) * 1000) : null;
  const v = /Stream #[^\n]*?(?:Video|Image)[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(text);
  return { durationMs, width: v ? Number(v[1]) : null, height: v ? Number(v[2]) : null };
}

const secs = (ms: number) => (Math.max(0, ms) / 1000).toFixed(3);

/** One frame of `video` at `tMs`, as a PNG at `out`. */
export function frameAt(video: string, tMs: number, out: string): string {
  need(video);
  run([...BASE, '-ss', secs(tMs), '-i', video, '-frames:v', '1', '-y', out]);
  return out;
}

/**
 * The video's index picture: four frames (10, 35, 60, 85 % of its length) side by side in one JPEG,
 * at most 2400 px wide, so one description covers the whole video.
 */
export function indexStrip(video: string, durationMs: number, out: string): string {
  need(video);
  const dir = mkdtempSync(join(tmpdir(), 'dc-studio-'));
  try {
    const shots = [0.1, 0.35, 0.6, 0.85].map((f, i) => frameAt(video, Math.floor(durationMs * f), join(dir, `f${i}.png`)));
    run([...BASE, ...shots.flatMap((s) => ['-i', s]), '-filter_complex', "[0][1][2][3]hstack=inputs=4,scale='min(2400,iw)':-2", '-q:v', '3', '-y', out]);
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** An image (or a frame) shrunk to at most `maxPx` wide, as a JPEG: an index copy is always small. */
export function shrink(image: string, out: string, maxPx = 2048): string {
  need(image);
  run([...BASE, '-i', image, '-vf', `scale='min(${maxPx},iw)':-2`, '-frames:v', '1', '-q:v', '3', '-y', out]);
  return out;
}

/** A region of an image (or of a video frame at `tMs`) as a PNG. */
export function cropRegion(src: string, r: { x: number; y: number; w: number; h: number }, out: string, tMs?: number): string {
  need(src);
  const w = Math.max(1, Math.round(r.w));
  const h = Math.max(1, Math.round(r.h));
  const crop = `crop=${w}:${h}:${Math.max(0, Math.round(r.x))}:${Math.max(0, Math.round(r.y))}`;
  run([...BASE, ...(tMs !== undefined ? ['-ss', secs(tMs)] : []), '-i', src, '-vf', crop, '-frames:v', '1', '-y', out]);
  return out;
}

/** The same as {@link probe} but async (the render worker does not block its progress reads). */
export function probeAsync(abs: string): Promise<Probe> {
  need(abs);
  return new Promise((resolve) => {
    execFile(bin(), ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file', '-i', abs], { timeout: 20_000 }, (_err, _out, stderr) => resolve(parseProbe(String(stderr))));
  });
}
