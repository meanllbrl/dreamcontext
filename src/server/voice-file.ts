/**
 * `dreamcontext voice speak`: text in, an audio FILE out, spoken by dreamcontext's own voice.
 *
 * WHY THIS EXISTS. An agent asked "sesli anlat" / "make a spoken summary" had no way to reach the
 * voice the app reads aloud with (it lived only behind the chat's `dream-voice` block and the
 * Telegram voice), so it improvised: OpenAI TTS straight, then macOS `say`, a robotic voice. This
 * is the one path: the SAME `speakSummary` (model chain, pinned voice, redaction, `ttsGate`) as
 * read-aloud and Telegram, written to a file. It never falls back to another engine; a failure
 * says why and what fixes it, so the agent tells the owner instead of reaching for `say`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, unlinkSync, mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { speakSummary, type SpeakDeps } from './voice-speak.js';
import { findFfmpeg, FFMPEG_TIMEOUT_MS } from '../lib/voice/transcribe.js';

/** About 12 minutes of speech: a long spoken summary, still a few cents. */
export const MAX_FILE_CHARS = 12_000;

/** ffmpeg arguments per output type (the input is the WAV `speakSummary` made). */
export const FILE_FORMATS: Readonly<Record<string, readonly string[]>> = {
  '.mp3': ['-c:a', 'libmp3lame', '-b:a', '64k'],
  '.m4a': ['-c:a', 'aac', '-b:a', '64k'],
  '.ogg': ['-c:a', 'libopus', '-b:a', '32k', '-application', 'voip'],
  '.opus': ['-c:a', 'libopus', '-b:a', '32k', '-application', 'voip'],
};

export type SpeakFileResult =
  | { ok: true; path: string; seconds: number }
  | { ok: false; reason: 'bad_format' | 'no_key' | 'too_long' | 'nothing_speakable' | 'no_ffmpeg' | 'failed'; message: string };

const MESSAGES: Record<Exclude<SpeakFileResult, { ok: true }>['reason'], string> = {
  bad_format: 'Use an output file ending in .mp3, .m4a, .ogg, .opus or .wav.',
  no_key: 'dreamcontext\'s voice is not set up on this Mac: add an OpenRouter key in Settings › Voice. Tell the owner this; do not use another voice (no macOS say, no direct OpenAI).',
  too_long: `The text is too long to speak in one file (over ${MAX_FILE_CHARS} characters). Shorten it for the ear.`,
  nothing_speakable: 'Nothing in the text can be spoken (only links, paths or code).',
  no_ffmpeg: 'ffmpeg is not installed, so only a .wav file can be made. Use --out <name>.wav.',
  failed: 'The voice could not be made just now (the speech service did not answer). Try once more; if it fails again, send the text and say the voice failed.',
};

export async function speakToFile(
  text: string,
  out: string,
  opts: { home?: string; deps?: SpeakDeps; ffmpeg?: string | null; signal?: AbortSignal } = {},
): Promise<SpeakFileResult> {
  const fail = (reason: keyof typeof MESSAGES): SpeakFileResult => ({ ok: false, reason, message: MESSAGES[reason] });
  const path = resolve(out);
  const ext = extname(path).toLowerCase();
  if (ext !== '.wav' && !FILE_FORMATS[ext]) return fail('bad_format');
  const ffmpeg = ext === '.wav' ? null : (opts.ffmpeg === undefined ? findFfmpeg() : opts.ffmpeg);
  if (ext !== '.wav' && !ffmpeg) return fail('no_ffmpeg');
  const r = await speakSummary(text, {
    format: 'wav', maxChars: MAX_FILE_CHARS,
    ...(opts.home ? { home: opts.home } : {}), ...(opts.deps ? { deps: opts.deps } : {}), ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!r.ok) return fail(r.reason);
  if (!r.wav) return fail('failed');
  mkdirSync(dirname(path), { recursive: true });
  if (ext === '.wav') {
    writeFileSync(path, r.wav);
    return { ok: true, path, seconds: r.seconds };
  }
  const dir = mkdtempSync(join(tmpdir(), 'dc-voice-'));
  const wav = join(dir, 'speech.wav');
  try {
    writeFileSync(wav, r.wav);
    const run = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, ...FILE_FORMATS[ext]!, path], { stdio: 'ignore', timeout: FFMPEG_TIMEOUT_MS * 4 });
    if (run.status !== 0) {
      try { unlinkSync(path); } catch { /* never written */ }
      return fail('failed');
    }
  } finally {
    try { unlinkSync(wav); } catch { /* gone */ }
    try { rmdirSync(dir); } catch { /* gone */ }
  }
  return { ok: true, path, seconds: r.seconds };
}
