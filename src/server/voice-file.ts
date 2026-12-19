/**
 * `dreamcontext voice speak`: text in, an audio FILE out, spoken by dreamcontext's own voice.
 *
 * WHY THIS EXISTS. An agent asked "sesli anlat" / "make a spoken summary" had no way to reach the
 * voice the app reads aloud with (it lived only behind the chat's `dream-voice` block and the
 * Telegram voice), so it improvised: OpenAI TTS straight, then macOS `say`, a robotic voice. This
 * is the one path: the SAME `speakSummary` (model chain, pinned voice, redaction, `ttsGate`) as
 * read-aloud and Telegram, written to a file. It never falls back to another engine; a failure
 * says why and what fixes it, so the agent tells the owner instead of reaching for `say`.
 *
 * A `failed` voice carries its CAUSE (owner 2026-12-18: a Super could only say "the speech
 * service did not answer, I cannot see why"): each step that failed (key, credit, rate limit,
 * model, provider, network, timeout, this Mac's own limiter, ffmpeg), the provider's status and
 * a short redacted piece of its message, and the next step that fits the cause.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, unlinkSync, mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { speakSummary, type SpeakDeps } from './voice-speak.js';
import { findFfmpeg, FFMPEG_TIMEOUT_MS } from '../lib/voice/transcribe.js';
import { causeLine, causeNext, cleanDetail, decidingCause, type FailCause } from '../lib/failure-cause.js';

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
  | { ok: false; reason: 'bad_format' | 'no_key' | 'too_long' | 'nothing_speakable' | 'no_ffmpeg' | 'failed'; message: string;
      /** `failed` only: each cause, one line each (`causeLine`), and what to do next. */
      cause?: string[]; next?: string };

const MESSAGES: Record<Exclude<SpeakFileResult, { ok: true }>['reason'], string> = {
  bad_format: 'Use an output file ending in .mp3, .m4a, .ogg, .opus or .wav.',
  no_key: 'dreamcontext\'s voice is not set up on this Mac: add an OpenRouter key in Settings › Voice. Tell the owner this; do not use another voice (no macOS say, no direct OpenAI).',
  too_long: `The text is too long to speak in one file (over ${MAX_FILE_CHARS} characters). Shorten it for the ear.`,
  nothing_speakable: 'Nothing in the text can be spoken (only links, paths or code).',
  no_ffmpeg: 'ffmpeg is not installed, so only a .wav file can be made. Use --out <name>.wav.',
  failed: 'The voice could not be made just now and no cause was reported. Try once more; if it fails again, send the text and say the voice failed.',
};

/** A failed voice with its causes: the message names them and ends with the step that fits. */
export function failedVoice(why: readonly FailCause[] | undefined): Extract<SpeakFileResult, { ok: false }> {
  if (!why?.length) return { ok: false, reason: 'failed', message: MESSAGES.failed };
  const cause = why.map(causeLine);
  const next = causeNext(decidingCause(why), 'Settings › Voice');
  return {
    ok: false, reason: 'failed', cause, next,
    message: `The voice could not be made: ${cause.join('; ')}. ${next} Never use another voice (no macOS say).`,
  };
}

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
  if (!r.ok) return r.reason === 'failed' ? failedVoice(r.why) : fail(r.reason);
  if (!r.wav) return failedVoice([{ step: 'provider', detail: 'no audio came back' }]);
  mkdirSync(dirname(path), { recursive: true });
  if (ext === '.wav') {
    writeFileSync(path, r.wav);
    return { ok: true, path, seconds: r.seconds };
  }
  const dir = mkdtempSync(join(tmpdir(), 'dc-voice-'));
  const wav = join(dir, 'speech.wav');
  try {
    writeFileSync(wav, r.wav);
    const run = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, ...FILE_FORMATS[ext]!, path], { stdio: ['ignore', 'ignore', 'pipe'], timeout: FFMPEG_TIMEOUT_MS * 4 });
    if (run.status !== 0) {
      try { unlinkSync(path); } catch { /* never written */ }
      // The voice WAS made: only the conversion failed, and a .wav needs none.
      const said = run.error ? run.error.message : String(run.stderr ?? '').trim().split('\n').pop() ?? '';
      const r = failedVoice([{ step: run.signal ? 'timeout' : 'convert', detail: cleanDetail(said || `exit ${run.status}`), what: 'ffmpeg' }]);
      return { ...r, next: 'The speech itself was made; use --out <name>.wav, which needs no conversion.', message: `The voice could not be made: ${r.cause!.join('; ')}. The speech itself was made; use --out <name>.wav, which needs no conversion.` };
    }
  } finally {
    try { unlinkSync(wav); } catch { /* gone */ }
    try { rmdirSync(dir); } catch { /* gone */ }
  }
  return { ok: true, path, seconds: r.seconds };
}
