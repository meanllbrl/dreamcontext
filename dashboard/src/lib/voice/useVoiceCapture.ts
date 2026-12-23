/**
 * Push-to-talk capture: hold the button, speak, release, get a transcript.
 *
 * ── THE APP RECORDS ITS OWN WAV, AND THAT IS NOT A PREFERENCE ───────────────────────────
 * Transcription is a chat completion with a base64 `input_audio` part, and upstream accepts
 * `wav` or `mp3` and nothing else. `MediaRecorder` produces neither (WebKit: `audio/mp4`,
 * Chromium: `audio/webm`), a webview has no converter, and the refusal arrives as a 400
 * several seconds after the button is released. So the samples are taken straight off the
 * graph and encoded here (`wavEncoder.ts`) — which also deleted the container probe this
 * file used to open with, and with it a whole class of "which engine are we in" branching.
 *
 * ── THE SAME NODE MEASURES AND RECORDS ──────────────────────────────────────────────────
 * One `ScriptProcessorNode` hands us every frame; the RMS meter and the tape read the SAME
 * buffer. That is why the silence gate can no longer disagree with what was recorded, which
 * is exactly how it failed before: the meter lived on a `requestAnimationFrame` loop over an
 * AudioContext that was never resumed, so it reported silence for every take while
 * `MediaRecorder` happily captured the sentence. `ScriptProcessorNode` is deprecated and
 * chosen anyway — an AudioWorklet needs a separately-loaded module, which in a bundled
 * desktop webview buys a Blob-URL dance for a node that works everywhere today.
 *
 * ── THE CONTEXT IS OPENED INSIDE THE GESTURE ────────────────────────────────────────────
 * WebKit only starts an AudioContext for a real user gesture. Created after
 * `await getUserMedia` it stays `suspended`, and a suspended graph delivers silence.
 *
 * ── THE DEVICE IS ASKED FOR THE PROCESSED SIGNAL, BECAUSE THE RAW ONE IS SILENT ─────────
 * `getUserMedia({ audio: true })` hands over the microphone after the browser's voice-call
 * chain: echo cancellation, noise suppression and automatic gain control. From 2026-09-12
 * this file asked for all three OFF, on the reasoning that they are tuned for telephony and
 * lossy in the band a recogniser reads. On WebKit/macOS that reasoning never got to matter:
 * the three are ONE switch there (the voice-processing audio unit), and with it off the
 * built-in microphone arrives roughly 30x quieter.
 *
 * MEASURED 2026-09-29, the owner speaking continuously into a MacBook Pro's built-in mic,
 * a bare WKWebView running this exact graph (peak RMS over 5 s, half-second slices):
 *   echoCancellation/NS/AGC off, 16 kHz context   0.009  (slices 0.000-0.002)
 *   echoCancellation/NS/AGC off, 48 kHz context   0.008  (slices 0.001-0.005)
 *   defaults (processing on),    16 kHz context   0.216  (slices 0.013-0.216)
 *   defaults (processing on),    48 kHz context   0.131  (slices 0.024-0.131)
 * The raw take sits at the silence gate's noise floor, so every take was refused as silent
 * before it was ever uploaded. The owner heard that as "the microphone dies when I press the
 * hotkey" (and saw the input level in System Settings drop when the take started). A take
 * that is heard beats a cleaner take that is not.
 *
 * The echo-cancellation worry that motivated the raw request is smaller than it looked,
 * too: read-aloud is opt-in, and starting a take barges in on anything still speaking, so
 * the canceller has little of the machine's own voice to adapt to.
 *
 * The flags are asked ON explicitly rather than left to defaults, so a future default change
 * cannot turn this back into a silent microphone, and `ideal` rather than exact, so a device
 * that cannot honour one still opens. A browser that refuses the constraint object outright
 * falls back to `{ audio: true }`.
 *
 * ── AND CAPTURED AT 16 kHz WHERE THE PLATFORM ALLOWS IT ─────────────────────────────────
 * An AudioContext built with `{ sampleRate: 16000 }` makes the platform's own resampler do
 * the rate conversion, and it is a better one than anything worth shipping in this file.
 * Where that is refused, the take is captured at the device's rate and `wavEncoder.ts`
 * resamples it with a windowed-sinc filter.
 *
 * ── THE SILENCE GATE IS THE ONLY DEFENCE AGAINST A HALLUCINATED SENTENCE ────────────────
 * The transcription model returns text with no confidence signal, so a take of pure silence
 * can come back as a confident, entirely invented sentence — and that sentence would be
 * submitted to a TOOL-ENABLED agent as if the owner had said it. Two client-side checks
 * stand between those: a minimum duration (the tap-instead-of-hold case) and an RMS floor
 * (the "held it but never spoke" case). An empty transcript is likewise never submitted.
 *
 * ── TRACKS ARE STOPPED AFTER EVERY TAKE ─────────────────────────────────────────────────
 * Not tidiness: a live track keeps the macOS microphone indicator lit, which tells the owner
 * the app is listening when it is not.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { wavFromTake, TARGET_SAMPLE_RATE, mergeChunks, resample, rmsOf, frameSizeFor } from './wavEncoder';
import {
  LiveTakeUpload, pcm16Bytes, LIVE_CHUNK_MS, pendingLiveTakeFor, claimLiveTake, releaseLiveTake, takeAudioUrl,
  LIVE_TAKE_RELEASED, MAC_TAKE_KEPT, listMacTakes, claimMacTake, deleteMacTake, deliveredMacTake, type MacTake,
} from './liveTake';
import { turnTrace } from './turnTrace';
import { unlock as unlockCue, play as playCue } from './cuePlayer';
import {
  onNativeLevel, probeNativeMic, nativeMicReady, nativeTapeReady, announcePage, randomId,
  nativeInputName, type NativeTake,
} from './nativeMic';
import { NativeTape, readingShell, endOnlyShell, END_ONLY_MAX_MS, type TakeCopy } from './nativeTape';
import { readMicPermission, type MicPermission } from './micPermission';
import { logCapture } from './captureLog';
import { openLiveInput, keepRunning, inputIsDead, DEAD_INPUT_MS, type LiveInput } from './micInput';
import { recordPhoneEvent } from '../phoneConnLog';
import { readPhoneMicPermission } from './phoneMicHint';
import { registerUnsentSource } from '../unsentText';
import type { TakeLive } from './takeState';

/**
 * The constraint object: the voice-processing chain ON, one channel.
 *
 * NOT the raw device: on WebKit/macOS turning the chain off leaves the built-in microphone
 * ~30x quieter, below the silence gate. See the module note for the measurement.
 */
export const MIC: MediaTrackConstraints = {
  echoCancellation: { ideal: true },
  noiseSuppression: { ideal: true },
  autoGainControl: { ideal: true },
  channelCount: { ideal: 1 },
};

/** A take shorter than this was a tap, not a hold. */
export const MIN_TAKE_MS = 300;

/**
 * The STRICTEST the speech gate ever gets: the level calibrated when the browser's automatic
 * gain control was doing the levelling for us.
 *
 * It is now a CEILING on the threshold rather than the threshold itself — see
 * {@link speechThreshold}.
 */
export const RMS_FLOOR = 0.012;

/**
 * The absolute floor, below which a take is not speech on any device.
 *
 * This is the one number that is not relative to anything, and it is deliberately far down:
 * its only job is to catch a microphone that is delivering nothing at all, where "peak is
 * several times the noise" would otherwise be satisfied by two adjacent flavours of zero.
 */
export const ABSOLUTE_RMS_FLOOR = 0.0015;

/** How far a take's loudest moment must rise above its own quietest one to be speech. */
export const SPEECH_OVER_NOISE = 3.5;

/**
 * The peak RMS this take had to reach, given how quiet its own quietest moment was.
 *
 * ── WHY THE GATE BECAME RELATIVE, 2026-09-12 ────────────────────────────────────────────
 * FOUND IN REVIEW, and it is the regression that would have traded one complaint for a worse
 * one. {@link RMS_FLOOR} was measured against a capture path that asked the browser for
 * automatic gain control; the raw-device capture this mode used from 2026-09-12 to 2026-09-29
 * switched AGC off, and a quiet speaker at arm's length can then land 20 dB —
 * about 10x in amplitude — under where the same voice used to arrive. A fixed absolute floor
 * calibrated on the boosted signal would have started discarding real sentences as silence,
 * with no transcript at all: "the dictation is bad" replaced by "the dictation did not
 * happen".
 *
 * The insight that makes the fix simple is that AGC boosted the ROOM as well as the voice. So
 * the ratio between them barely moved; only the absolute level did. The gate therefore asks
 * about the ratio, and keeps the old absolute number as a CEILING it may never exceed:
 *
 *   threshold = max(ABSOLUTE_RMS_FLOOR, min(RMS_FLOOR, noise × SPEECH_OVER_NOISE))
 *
 * The capture is processed again ({@link MIC}), and the relative gate stays: it costs nothing
 * and still covers a device or engine whose chain does not level the signal.
 *
 * By construction this can only ever ACCEPT MORE than the old rule did, never less — so it
 * cannot introduce a new false "that take was silent". And it still refuses a take of pure
 * room tone, where the peak IS the noise and therefore cannot be several times it.
 */
export function speechThreshold(noiseRms: number): number {
  if (!Number.isFinite(noiseRms) || noiseRms <= 0) return RMS_FLOOR;
  return Math.max(ABSOLUTE_RMS_FLOOR, Math.min(RMS_FLOOR, noiseRms * SPEECH_OVER_NOISE));
}

export { rmsOf, frameSizeFor } from './wavEncoder';

/** How many samples one published level covers at 48 kHz. See {@link levelSlices}. */
export const LEVEL_SLICE = 1024;

/**
 * The meter's slice, and the graph's frame, for a context running at `rate`.
 *
 * Both used to be constants sized for 48 kHz, and both are wrong the moment the context is
 * opened at 16 kHz (see the module note): a 4096-sample frame is 85 ms at 48 kHz and 256 ms
 * at 16 kHz, which is a meter that updates four times a second and a silence gate that can
 * miss a short take entirely. Sizing them in TIME rather than in samples keeps the meter at
 * ~47 Hz and the frame at ~85 ms whatever rate the platform gave us.
 */
export function sliceFor(rate: number): number {
  return Math.max(128, Math.round(rate / 47));
}

/**
 * One audio frame, split into the level values the meter draws.
 *
 * Pure, and separated from the audio callback so the CONTRACT is testable without a
 * microphone: a 4096-sample frame must yield FOUR measurements, each a real RMS of its own
 * quarter. Publishing one value per frame instead — the obvious version — is ~12 Hz at
 * 48 kHz, which is visibly steppy; and interpolating between frames would draw a meter that
 * is partly invention, in a component whose entire job is to be believed.
 *
 * A trailing partial slice is DROPPED rather than measured short: an RMS over fewer samples
 * is not comparable to its neighbours, and one wrong-height bar at the end of every frame is
 * a periodic artefact that looks like signal.
 */
export function levelSlices(frame: Float32Array, step = LEVEL_SLICE): number[] {
  const out: number[] = [];
  for (let i = 0; i + step <= frame.length; i += step) {
    out.push(rmsOf(frame.subarray(i, i + step)));
  }
  return out;
}

export type TakeVerdict = 'ok' | 'too-short' | 'silent';

/**
 * Below this, a take's loudest frame is digital silence (about -100 dBFS): no microphone in a
 * room, however quiet, measures that low. The input is delivering nothing at all.
 */
export const DEAD_PEAK = 1e-5;

/** {@link TakeVerdict}, plus the input that delivered nothing. */
export type CaptureVerdict = TakeVerdict | 'no-signal';

/**
 * The verdict for a take, telling a microphone that delivered NOTHING apart from a tap and a
 * quiet room. Pure, so it is tested without a microphone.
 *
 * ── WHY 'no-signal' EXISTS, 2026-11-13 ──────────────────────────────────────────────────────
 * Reported: after the screen locked or headphones went in or out, dictation stopped typing.
 * A dead input hands over no frames, or frames of exact zeros, and the gate named both a
 * mistake of the owner's: no frames was "Hold" (a tap), zeros was "Nothing heard, closer to
 * the mic". Neither is true and neither helps; the owner held the key, spoke, and was told to
 * do what they had just done. Now the gate says the microphone got no sound, and which one.
 *
 * `heldMs` is how long the input was meant to be delivering (the press, less the device's
 * opening); a hold that short is a tap whatever arrived.
 */
export function judgeCapture(c: {
  heldMs: number; durationMs: number; frames: number; peak: number; floor: number;
}): CaptureVerdict {
  if (c.heldMs < MIN_TAKE_MS) return 'too-short';
  if (c.frames === 0 || c.peak < DEAD_PEAK) return 'no-signal';
  return judgeTake(c.durationMs, c.peak, c.frames > 1 ? c.floor : Infinity);
}

/** The verdict for a native take, from the body the shell handed over. */
export function nativeTakeVerdict(got: Pick<NativeTake, 'rate' | 'samples' | 'openedMs' | 'wallMs'>): CaptureVerdict {
  return tapeVerdict({
    openedMs: got.openedMs, wallMs: got.wallMs, heldMs: got.wallMs - (got.openedMs ?? 0),
    capturedMs: got.rate > 0 ? (got.samples.length / got.rate) * 1000 : 0,
  }, measureTake(got.samples, got.rate));
}

/** The same verdict from what a tape measured on the way (a long one keeps no samples). */
export function tapeVerdict(
  t: { openedMs: number | null; wallMs: number; heldMs: number; capturedMs: number },
  m: { peak: number; floor: number; frames: number },
): CaptureVerdict {
  // Let go while the input was still opening (a headset can take a second or two): a short hold,
  // not a dead microphone.
  if (t.openedMs === null && t.wallMs < DEAD_INPUT_MS) return 'too-short';
  return judgeCapture({ heldMs: t.heldMs, durationMs: t.capturedMs, ...m });
}

/** A native take that failed: a shell that stopped answering is not a permission problem. */
export function micFailureMessage(err: unknown): string {
  return /did not answer/.test(String((err as { message?: string })?.message ?? err))
    ? 'The microphone stopped answering. Try again; if it keeps happening, restart the app.'
    : 'The microphone is not available. Check the permission in System Settings.';
}

/** What the owner is told when the input delivered nothing: which device, and what to do. */
export function noSignalMessage(device: string | null | undefined): string {
  const name = (device || '').trim();
  return `${name ? `No sound reached the app from "${name}".` : 'No sound reached the app from the microphone.'}`
    + ' Check the input in System Settings → Sound, or unplug and plug the headset in again. If it stays silent, quit and reopen the app.';
}

/** Does macOS refuse this app the microphone? It then delivers zeros, not an error. */
export function micRefused(p: MicPermission): boolean {
  return p === 'denied' || p === 'restricted' || p === 'prompt';
}

export const MIC_REFUSED_MESSAGE =
  'macOS does not let dreamcontext use the microphone. Allow it in System Settings → Privacy & Security → Microphone.';

/** How far a take has got. See {@link stopVerdict} for why the phase is tracked separately
 *  from "is there a recorder". */
export type TakePhase = 'idle' | 'opening' | 'recording' | 'uploading';

/**
 * What releasing the button should DO, given how far the take has got. Pure, so the rule can
 * be tested without a microphone, a permission dialog or a race.
 *
 * The distinction that matters is between the two phases with NO recorder object, which an
 * earlier version conflated and which is the bug this function exists to prevent:
 *   • `opening` — the device has not opened yet (`getUserMedia` is still awaiting the OS
 *     permission dialog). The take must be CANCELLED, not merely un-guarded: otherwise the
 *     coroutine goes on to start a recorder that no handle can stop, leaving a live track
 *     with the mic indicator lit and the busy guard already open for a second capture.
 *   • `uploading` — capture is over and the recorder was torn down on purpose. A stray
 *     release here must do NOTHING; the guard belongs to the upload.
 */
export function stopVerdict(phase: TakePhase): 'cancel' | 'stop-recorder' | 'ignore' {
  if (phase === 'opening') return 'cancel';
  if (phase === 'recording') return 'stop-recorder';
  return 'ignore';
}

/**
 * ── A TAKE THAT NEVER FINISHES OPENING IS GIVEN UP, NEVER WAITED ON FOREVER ─────────────────
 * Reported 2026-12-13 (owner, iPhone: "uygulamayı kapatıp tekrar açmadan hiçbir şekilde ses
 * kaydını durduramıyorum"). `getUserMedia` on iOS can simply never settle (the audio session held
 * by a call, Siri or another app; a page brought back from the background). The take then sat in
 * `opening` for good: the busy guard closed, every later press refused, nothing to stop, until the
 * app was killed. Now an opening has a deadline, and a second press after a beat starts afresh.
 */
/** A press this long after a take began opening, while it still has not, starts a new take. */
export const OPEN_RETRY_MS = 1500;
/** How long an opening may take before it is looked at: still waiting on the OS sheet, or stuck. */
export const OPEN_STALL_MS = 8000;
/** With no way to read the permission, an opening is given up after this long. */
export const OPEN_GIVE_UP_MS = 20_000;
/** Even with the OS sheet possibly up (`prompt`, which is also what iOS reads under its default
 *  "Ask" setting while nothing is shown), an opening is given up after this long. */
export const OPEN_PROMPT_GIVE_UP_MS = 60_000;

/** What a press does while the take before it is still opening. Pure. */
export function pressWhileOpening(sinceOpenMs: number): 'refuse' | 'restart' {
  return sinceOpenMs >= OPEN_RETRY_MS ? 'restart' : 'refuse';
}

/**
 * An opening past {@link OPEN_STALL_MS}: the OS sheet still up (`prompt`) is waited on, as the
 * owner may be reading it, up to {@link OPEN_PROMPT_GIVE_UP_MS}; anything else is a device that
 * will not open, given up. With no answer
 * (`unknown`, an engine without the Permissions API) it is waited on until {@link OPEN_GIVE_UP_MS}.
 */
export function openingVerdict(permission: 'granted' | 'prompt' | 'denied' | 'unknown', sinceOpenMs: number): 'wait' | 'give-up' {
  if (permission === 'prompt') return sinceOpenMs >= OPEN_PROMPT_GIVE_UP_MS ? 'give-up' : 'wait';
  if (permission === 'unknown') return sinceOpenMs >= OPEN_GIVE_UP_MS ? 'give-up' : 'wait';
  return 'give-up';
}

/** What the owner reads when the microphone never opened. */
export const OPEN_FAILED_MESSAGE = 'The microphone did not open. Try again.';

/**
 * Should this take be uploaded at all? Pure, so the rule can be tested without a microphone.
 * Order matters for the message the owner sees: a tap is a different mistake from a silence.
 *
 * `noiseRms` is the take's own quietest frame. Absent (or unmeasurable) it defaults to
 * `Infinity`, which collapses {@link speechThreshold} back to the old fixed floor — so a
 * caller that cannot measure the room is held to the stricter rule rather than to none.
 */
export function judgeTake(durationMs: number, peakRms: number, noiseRms = Infinity): TakeVerdict {
  if (durationMs < MIN_TAKE_MS) return 'too-short';
  if (peakRms < speechThreshold(noiseRms)) return 'silent';
  return 'ok';
}

/**
 * The silence gate's two numbers for a take that arrived as ONE buffer (the native path), measured
 * exactly as the WebKit path measures its frames: per ~85 ms frame, the loudest and the quietest.
 * A trailing partial frame is ignored, as the graph never delivers one. Pure, so the gate can be
 * checked against real recordings without a microphone.
 *
 * The floor is the ROOM, so digital zeros do not count, nor the frames beside them (part zeros):
 * an input that opens on a few zeros, or was re-opened after two seconds of them (`mic.rs`),
 * measured a floor of 0, which {@link speechThreshold} reads as "unknown" and answers with its
 * strictest number. A quiet voice on a raw microphone was then refused as silence.
 */
export function measureTake(samples: Float32Array, rate: number): { peak: number; floor: number; frames: number } {
  const size = frameSizeFor(rate);
  const levels: number[] = [];
  for (let at = 0; at + size <= samples.length; at += size) levels.push(rmsOf(samples.subarray(at, at + size)));
  return measureLevels(levels);
}

/** {@link measureTake} from the levels alone. */
export function measureLevels(levels: readonly number[]): { peak: number; floor: number; frames: number } {
  const dead = (i: number) => i >= 0 && i < levels.length && levels[i] === 0;
  let peak = 0;
  let floor = Infinity;
  levels.forEach((level, i) => {
    peak = Math.max(peak, level);
    if (!dead(i - 1) && !dead(i) && !dead(i + 1)) floor = Math.min(floor, level);
  });
  return { peak, floor, frames: levels.length };
}

/**
 * What the server is told about how a take was captured, logged next to its transcript
 * (`~/.dreamcontext/logs/voice.jsonl`). The numbers that answer "were my first words lost" and
 * "did the page drop audio mid-take": how long after the press the first sample landed, and how
 * much audio was captured against how long the take lasted.
 */
export interface TakeMeta {
  source: 'native' | 'webkit';
  rate: number;
  /** ms from the take opening (the press) to the first captured sample. */
  firstSampleMs: number | null;
  /** ms of audio actually captured, and ms the take lasted on the wall clock. */
  capturedMs: number;
  wallMs: number;
}

/** Every state the mic button can be in. `awaiting-confirmation` belongs to the Composer,
 *  which owns the pending text; capture itself is done by then. */
export type CaptureState =
  | 'idle'
  | 'recording'
  | 'transcribing'
  | 'too-short'
  | 'silent'
  /** The input delivered nothing at all (a device gone after sleep, a headset swap): `error`
   *  names the device. See {@link judgeCapture}. */
  | 'no-signal'
  /** The Mac could not understand the take, twice, and sent nothing ("Anlayamadım"). */
  | 'garbled'
  | 'error'
  | 'unconfigured';

/**
 * How many times a failed transcription is tried AGAIN before the owner is told (owner,
 * 2026-10-04: "if transcription fails let's try 2 times before saying that it failed").
 */
export const STT_RETRIES = 2;
/** The wait before retry n (1-based): a cold whisper server needs a moment, not a hammering. */
export function sttRetryDelayMs(attempt: number): number {
  return attempt <= 1 ? 700 : 1600;
}

/**
 * Is this transcription failure worth another try? A network failure, the server being busy,
 * a 5xx and `stt_failed` are this take's bad luck. `stt_unconfigured` (no dictation installed,
 * a take in a format we refuse), a take too large, and a refusal of the caller are not: the
 * same bytes would fail the same way.
 */
export function sttRetryable(status: number | null, error: string | undefined): boolean {
  if (status === null) return true;                      // the request never answered
  if (error === 'stt_unconfigured' || status === 413 || status === 403) return false;
  if (status === 429 || status >= 500) return true;
  return error === 'stt_failed' && status !== 400;
}

export interface VoiceCapture {
  state: CaptureState;
  /** 0 on the first transcription attempt; 1..STT_RETRIES while a failed one is retried. */
  attempt: number;
  /** Seconds elapsed in the current take, for the button's live readout. */
  elapsed: number;
  /** True while a take is anywhere in the pipeline — the busy guard's source of truth. */
  busy: boolean;
  /** What the recorder does at this very moment, for a key that cannot wait for a render. Stable. */
  now: () => TakeLive;
  /** What went wrong, in the owner's terms. Never an upstream message. */
  error: string;
  /** What whisper made of a `garbled` take — shown dimmed, as plain text, never sent. */
  heard: string;
  /** The input that delivered nothing, on a `no-signal` take, when the OS named it. */
  device: string;
  /** `hotkey`: the shell opened this take at the hotkey's press, before the page heard of it. */
  start: (o?: { hotkey?: boolean }) => void;
  stop: () => void;
  /** Throw the take away: nothing is uploaded, nothing is sent (the phone's slide-left cancel,
   *  plan pwa-liquid-glass D16). A no-op at rest. */
  cancel: () => void;
  /** The longest this take gets, in seconds, and whether it is there (it pauses; null = no limit). */
  limit: number | null;
  atLimit: boolean;
  /** The take is held, not ended: the device stays open, nothing is appended to the tape and the
   *  clock stops (the phone's Pause, owner 2026-12-05). `state` stays `recording`, so the busy
   *  guard still holds; `stop()` sends what was recorded, `cancel()` drops it. */
  paused: boolean;
  /** Hold the take. A no-op unless one is recording. */
  pause: () => void;
  /** Go on recording onto the same tape. A no-op unless paused (and refused at the length cap). */
  resume: () => void;
  /** The tape so far as audio and a waveform, for the phone's preview; null with nothing on it. */
  preview: (bars?: number) => TakePreview | null;
  /** A streamed take: how much the Mac holds, and whether the connection is down. */
  link: TakeLink | null;
  /** A streamed take after Send: its last pieces going, then the Mac's parts. */
  progress: TakeProgress | null;
  /** iOS stopped the microphone (the app went to the background): the take was paused, kept. */
  interrupted: boolean;
  /** A take this phone left unfinished (a reload, the app killed), or one this chat of the desktop
   *  app lost (a quit, a closed window or chat), whole in the Mac's store. */
  recovered: { ms: number } | null;
  /** Send the recovered take (the owner's ↑): transcribed like any other. */
  sendRecovered: () => void;
  /** Throw the recovered take away. */
  dropRecovered: () => void;
  /**
   * The audio of the take being written out, set the moment transcription begins (so the chat
   * can show it as sent at once: owner 2026-12-07, "önce gitmeli, orada çevrilmeye çalışılmalı")
   * and kept after a failure. Cleared by the next take and once the transcript is handed over:
   * the composer holds its own copy of a failed one (its bubble), so nothing is lost.
   */
  audio: TakeAudio | null;
  /** Write a kept take out again (after a failure), as a new take. False when it cannot be
   *  ({@link canRetryTake}, or a take is running). */
  retry: (a: TakeAudio) => boolean;
  /**
   * Hand the take being written out to `listener` and free the recorder at once (owner
   * 2026-12-07: "ses kaydı direkt gidiyor ama composer'da bekliyoruz"). The take goes on exactly
   * as before (its retries, its parts, never deleted), but everything it says from here on goes
   * to `listener` only: the box is idle, the mic takes a new take. False (nothing changes) unless
   * a take is being written out. Leaving the page stops a detached take as it stops any other.
   */
  detach: (listener: (e: TakeEvent) => void) => boolean;
}

/** What a detached take says ({@link VoiceCapture.detach}), in the order it happens. */
export type TakeEvent =
  | { kind: 'progress'; progress: TakeProgress | null; attempt: number }
  | { kind: 'done'; text: string; take?: string; audio: TakeAudio }
  | { kind: 'garbled'; heard: string }
  | { kind: 'silent' }
  | { kind: 'failed'; error: string; permanent: boolean; audioGone?: boolean };

/** A kept take can be written out again from this device: its own copy, in one pass the Mac
 *  accepts (the phone's single-take cap; the laptop has none). A long streamed take was already
 *  written out in parts, each retried, and its file stays on the Mac. */
export function canRetryTake(a: TakeAudio, phone: boolean): boolean {
  return !!a.blob && a.ms > 0 && (!phone || a.ms <= PHONE_MAX_TAKE_MS);
}

/** What the phone's preview plays and draws: the tape so far (as a blob, or, for a long live take,
 *  the Mac's copy by URL), its length and one peak per bar (0..1). */
export interface TakePreview { blob?: Blob; url?: string; ms: number; peaks: number[] }

/**
 * The tape's waveform: one bar per equal slice of the samples, each the slice's RMS against
 * {@link PREVIEW_FULL_SCALE}, clamped to 0..1. Pure, so it is tested without a microphone.
 */
export const PREVIEW_FULL_SCALE = 0.14;
export function tapePeaks(frames: Float32Array[], bars: number): number[] {
  let total = 0;
  for (const f of frames) total += f.length;
  if (!total || bars <= 0) return [];
  const per = Math.max(1, Math.floor(total / bars));
  const out: number[] = [];
  let acc = 0;
  let n = 0;
  for (const f of frames) {
    for (let i = 0; i < f.length; i++) {
      acc += f[i] * f[i];
      n += 1;
      if (n === per && out.length < bars) {
        out.push(Math.min(1, Math.sqrt(acc / n) / PREVIEW_FULL_SCALE));
        acc = 0;
        n = 0;
      }
    }
  }
  if (n > 0 && out.length < bars) out.push(Math.min(1, Math.sqrt(acc / n) / PREVIEW_FULL_SCALE));
  return out;
}

/** The recorded audio of a take, beside its transcript: the phone keeps it to play its own
 *  voice bubble (plan pwa-liquid-glass C7). */
export interface TakeAudio {
  blob?: Blob;
  /** A long live take's audio on the Mac (`takeAudioUrl`), when the phone kept no copy. */
  url?: string;
  ms: number;
  /** The desktop app's own copy of it, in the store and the shell, until its words arrive:
   *  dropped with the audio ({@link TakeCopy}). */
  copy?: TakeCopy;
  /** The spans the Mac could not write out (each part retried): the message says which minutes. */
  failed?: Array<{ startMs: number; endMs: number }>;
}

/** What a streamed take's way to the Mac looks like right now (the recorder's one line). */
export interface TakeLink { savedMs: number; offline: boolean }

/** Where the end of a streamed take is: its last pieces still going, or the Mac's parts. */
export type TakeProgress = { stage: 'uploading'; leftMs: number } | { stage: 'parts'; done: number; total: number };

/** The streamed take keeps its own copy on the phone up to this length (the preview and the
 *  voice bubble play it with no network); past it, both play the Mac's copy. */
export const LOCAL_COPY_MAX_MS = 10 * 60 * 1000;

/**
 * The hands-free phone's longest take, ended and sent like a release. Under the Mac's own cap
 * for a phone take (`PHONE_MAX_STT_SECONDS` = 120 in src/lib/voice/limits.ts; the drift test holds
 * the margin): a message held past it is sent, never recorded in full and then refused.
 */
export const PHONE_MAX_TAKE_MS = 115_000;

/**
 * The phone's longest STREAMED take (owner 2026-12-05: "15 20 dk konuşuyorum", the brief: at
 * least 30 minutes): a minute under the Mac's three-hour cap (`LONG_TAKE_MAX_SECONDS`), which is
 * no practical cap. The take reaches the Mac while it is recorded (`liveTake.ts`).
 */
export const PHONE_LONG_TAKE_MS = 3 * 60 * 60 * 1000 - 60_000;

export interface VoiceCaptureOptions {
  /** The vault this take belongs to — `/stt` is vault-scoped. */
  vault: string | null;
  /** Called with a non-empty transcript and its take ref (when the server kept one). Never
   *  called for a rejected, empty or garbled take. */
  onTranscript: (text: string, take?: string, audio?: TakeAudio) => void;
  /** The conversation the take is dictated into: one of the server's language-context signals. */
  conv?: string | null;
  /**
   * The live input level (RMS, 0..1), roughly every 21 ms while a take is recording.
   *
   * DELIBERATELY NOT REACT STATE. It is read by a canvas that paints on its own rAF loop;
   * routing it through `setState` would re-render the composer at audio rate. Held in a ref
   * so a caller that re-creates the callback every render does not rebuild the audio graph.
   */
  onLevel?: (level: number) => void;
  /** End (and send) the take at this length, as letting go would. Unset: no limit (the laptop). */
  maxMs?: number;
  /** What the length cap does: `stop` ends and sends the take (default), `pause` holds it for
   *  the owner to hear and send (the phone: nothing goes without the send arrow). */
  atMax?: 'stop' | 'pause';
  /** The desktop app's composer: which chat an unfinished recording is offered to. */
  mac?: MacComposer;
  /** The phone dictates (its own caps apply to a take tried again). */
  phone?: boolean;
  /** Stream the take to the Mac while it is recorded (the phone; `liveTake.ts`): no length cap
   *  worth the name, a dropped connection or a reload loses at most the last few seconds. */
  stream?: boolean;
}

export interface MacComposer {
  /** The chat, as its draft is keyed. */
  box: string;
  /** It has no message yet. */
  fresh: boolean;
  /** Is it on screen inside the app (not garaged, not minimised)? A take never runs unseen. */
  onScreen?: () => boolean;
  /** Recordings a bubble or a chip of this chat already carries: never offered beside it. */
  carried?: () => ReadonlySet<string>;
}

/** PCM16 bytes (16 kHz mono) as one WAV blob. */
function wavBlobOf(pieces: Uint8Array[], rate = TARGET_SAMPLE_RATE): Blob {
  let n = 0;
  for (const p of pieces) n += p.length;
  const h = new DataView(new ArrayBuffer(44));
  const w = (o: number, t: string) => { for (let i = 0; i < t.length; i++) h.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); h.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true);
  h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, n, true);
  return new Blob([h.buffer, ...(pieces as unknown as BlobPart[])], { type: 'audio/wav' });
}

/** Bars from per-frame levels (RMS), each bar the RMS of its slice. Pure. */
export function levelPeaks(levels: readonly number[], bars: number): number[] {
  if (!levels.length || bars <= 0) return [];
  const per = Math.max(1, Math.floor(levels.length / bars));
  const out: number[] = [];
  for (let i = 0; i < levels.length && out.length < bars; i += per) {
    let acc = 0;
    let n = 0;
    for (let j = i; j < Math.min(levels.length, i + per); j++) { acc += levels[j] * levels[j]; n += 1; }
    out.push(Math.min(1, Math.sqrt(acc / n) / PREVIEW_FULL_SCALE));
  }
  return out;
}

export function useVoiceCapture({ vault, onTranscript, onLevel, maxMs, conv, atMax = 'stop', stream = false, mac, phone = false }: VoiceCaptureOptions): VoiceCapture {
  const macRef = useRef(mac);
  macRef.current = mac;
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  /** This composer, as the shell knows it: a press elsewhere never gets its take. */
  const ownerRef = useRef('');
  if (!ownerRef.current) ownerRef.current = randomId();
  /** The desktop app's take being recorded or paused (`nativeTape.ts`), or null. */
  const tapeRef = useRef<NativeTape | null>(null);
  /** Every tape whose words have not arrived: handed to the shell when this composer goes. */
  const tapesRef = useRef<Set<NativeTape>>(new Set());
  const [limit, setLimit] = useState<number | null>(null);
  const streamRef = useRef(stream);
  streamRef.current = stream;
  /** The streamed take's way to the Mac, its phone copy and its waveform (one level per frame). */
  const liveRef = useRef<LiveTakeUpload | null>(null);
  const localPcmRef = useRef<Uint8Array[]>([]);
  const localBytesRef = useRef(0);
  const localKeptRef = useRef(true);
  const levelsRef = useRef<number[]>([]);
  const [link, setLink] = useState<TakeLink | null>(null);
  const [progress, setProgress] = useState<TakeProgress | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const [recovered, setRecovered] = useState<{ ms: number } | null>(null);
  /** A take this phone left unfinished, adopted on mount (its unsent pieces already going). */
  const recoveredRef = useRef<LiveTakeUpload | null>(null);
  /** The takes being delivered after Send, a detached one beside the next (halted, never
   *  deleted, when the page goes away). */
  const deliveringRef = useRef<Set<LiveTakeUpload>>(new Set());
  /** Takes handed to their bubble (`detach`), by take number: they report there, never here. */
  const detachedRef = useRef<Map<number, (e: TakeEvent) => void>>(new Map());
  const vaultRef = useRef(vault);
  vaultRef.current = vault;
  const convRef = useRef(conv);
  convRef.current = conv;
  /** Read by the recording tick; `stopRef` is the stop below, which the tick cannot name yet. */
  const maxMsRef = useRef(maxMs);
  maxMsRef.current = maxMs;
  const atMaxRef = useRef(atMax);
  atMaxRef.current = atMax;
  const stopRef = useRef<() => void>(() => {});
  const pauseRef = useRef<() => void>(() => {});
  const [paused, setPaused] = useState(false);
  /** When the current pause began (0 = not paused) and how long earlier pauses lasted, so the
   *  clock and the length cap count only recorded time. */
  const pausedAtRef = useRef(0);
  const pausedMsRef = useRef(0);
  const skipFrameRef = useRef(false);
  /** Recorded time at `now`: the wall clock since the first sample, less every pause. */
  const recordedMs = (now: number) => {
    if (!startedAtRef.current) return 0;
    const held = pausedAtRef.current ? now - pausedAtRef.current : 0;
    return Math.max(0, now - startedAtRef.current - pausedMsRef.current - held);
  };
  const [state, setState] = useState<CaptureState>('idle');
  /** See {@link VoiceCaptureOptions.onLevel}: the audio callback reads the CURRENT listener,
   *  so a new closure each render never touches the graph. */
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [heard, setHeard] = useState('');
  const [device, setDevice] = useState('');
  const [attempt, setAttempt] = useState(0);
  /** See {@link VoiceCapture.audio}; the ref is what `retry` reads (no stale closure). */
  const [audio, setAudioState] = useState<TakeAudio | null>(null);
  const audioRef = useRef<TakeAudio | null>(null);
  const setAudio = useCallback((a: TakeAudio | null) => { audioRef.current = a; setAudioState(a); }, []);

  /** The WebKit take's input, re-opened in place when its device goes away (`micInput.ts`). */
  const inputRef = useRef<LiveInput | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  /** The take's context rate, kept past `teardown` (which drops the context): the tape left on a
   *  chat that unmounts mid-take is cut at the rate it was recorded at. */
  const rateRef = useRef(TARGET_SAMPLE_RATE);
  /** The tape: every frame the graph handed us, at the device's own sample rate. */
  const chunksRef = useRef<Float32Array[]>([]);
  /** The node feeding both the tape and the meter, kept so it can be disconnected. */
  const tapRef = useRef<ScriptProcessorNode | null>(null);
  const startedAtRef = useRef(0);
  const peakRef = useRef(0);
  /** The QUIETEST frame of the take — the room, near enough. What makes the speech gate
   *  relative to this microphone's own level rather than to one measured on another. */
  const floorRef = useRef(Infinity);
  /** How many frames were captured. Zero means the graph never ran for this take — see the
   *  fail-open in `finishTake`. */
  const meteredFramesRef = useRef(0);
  const tickRef = useRef(0);
  /** True between `start()` and the release, so a frame arriving after the take is over is
   *  dropped rather than appended to a tape nobody is holding. */
  const capturingRef = useRef(false);
  /** A take is unresolved from the moment the button goes down until the transcript (or a
   *  refusal) lands. `state` alone is not enough — it is React state and lags a fast
   *  double-tap by a render. */
  const inFlightRef = useRef(false);
  /**
   * Which take is current. Incremented when one BEGINS and again when one is CANCELLED, so
   * the async open below can ask "am I still the take that was asked for?" after every await.
   *
   * Found in review, and it is the first press after a fresh permission grant that triggers
   * it: `getUserMedia` does not resolve until the OS dialog is answered, so the button is
   * long since released by then. Without this token, `stop()` saw no recorder, freed the busy
   * guard, and the coroutine went on to build and START a recorder that nothing held a handle
   * to — a live track with the macOS mic indicator lit for good, a chunk array growing
   * unbounded, and the guard already open so the next press ran a SECOND capture alongside it.
   */
  const takeRef = useRef(0);
  /**
   * How far the current take has got. `stop()` needs this because "there is no recorder" is
   * ambiguous on its own: it means the device has not opened YET (cancel the take) during
   * `opening`, and it means the recorder has already been torn down (leave everything alone)
   * during `uploading`.
   */
  const phaseRef = useRef<TakePhase>('idle');
  /** A take being recorded, kept for preview or still on its way holds the page: a reload the
   *  window starts on its own (a newer build, `stalePageReload.ts`) waits for it. */
  const stateRef = useRef(state);
  stateRef.current = state;
  const audioHeldRef = useRef(false);
  /** Short takes still on their way to the Mac (`upload`), detached to a bubble or not. */
  const uploadingRef = useRef(0);
  audioHeldRef.current = audio !== null;
  useEffect(() => registerUnsentSource(() =>
    phaseRef.current !== 'idle' || stateRef.current === 'recording' || stateRef.current === 'transcribing' || audioHeldRef.current || uploadingRef.current > 0 || deliveringRef.current.size > 0,
  ), []);
  /** Unsubscribes the native level stream. */
  const nativeLevelOffRef = useRef<(() => void) | null>(null);
  /** When `start()` ran, for the WebKit take's first-sample latency. */
  const pressedAtRef = useRef(0);
  /** This take is on the native path (decided in `start()`). */
  const nativeTakeRef = useRef(false);
  /** Released (or paused) while the native take was still being claimed: done the moment it is. */
  const stopPendingRef = useRef(false);
  const pausePendingRef = useRef(false);

  // Learn now whether the shell records natively, so the first press already knows its path.
  useEffect(() => { void probeNativeMic(); }, []);

  /** Release the device and every meter attached to it. Idempotent. */
  const teardown = useCallback(() => {
    if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = 0; }
    capturingRef.current = false;
    pausedAtRef.current = 0;
    setPaused(false);
    nativeLevelOffRef.current?.();
    nativeLevelOffRef.current = null;
    if (tapRef.current) {
      tapRef.current.onaudioprocess = null;
      try { tapRef.current.disconnect(); } catch { /* already gone */ }
      tapRef.current = null;
    }
    // The macOS mic indicator stays lit for as long as ANY track is live.
    inputRef.current?.close();
    inputRef.current = null;
    if (audioCtxRef.current) audioCtxRef.current.onstatechange = null;
    void audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
  }, []);

  useEffect(() => () => {
    // Unmount CANCELS a take that is still opening, for exactly the reason `stop()` does.
    // `teardown()` alone is not enough here: during `opening` the stream has deliberately not
    // been assigned to `inputRef` yet, so a `getUserMedia` that resolves after this component
    // is gone would hand a live track to a coroutine whose teardown has already run — and the
    // mic indicator would stay lit with nothing left to switch it off. Narrow (it needs an
    // unmount while the OS permission dialog is up) and surfaced by review while checking the
    // fix above; closed here rather than left as a known hole in the same window.
    takeRef.current += 1;
    phaseRef.current = 'idle';
    teardown();
  }, [teardown]);

  /** Drop a take still opening (a device that never answered): its coroutine unwinds at its next
   *  check and stops any stream it is handed, and the guard is free for the next press. */
  const giveUpOpening = useCallback(() => {
    takeRef.current += 1;
    phaseRef.current = 'idle';
    teardown();
    inFlightRef.current = false;
  }, [teardown]);

  /** Read by a take's outlet, which outlives the render that started it. */
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  /**
   * One take's way out: what it says lands in this hook's state while it is the take here, and
   * at its bubble's listener once detached (`detach`). `alive` = still worth reporting (not
   * superseded by a new take, nor dropped on unmount); `attached` = the recorder is still its.
   */
  const takeOut = useCallback((take: number) => {
    const alive = () => takeRef.current === take || detachedRef.current.has(take);
    const attached = () => takeRef.current === take && !detachedRef.current.has(take);
    const emit = (e: TakeEvent) => {
      const listener = detachedRef.current.get(take);
      if (listener) { listener(e); return; }
      if (takeRef.current !== take) return;
      if (e.kind === 'progress') { setProgress(e.progress); setAttempt(e.attempt); return; }
      if (e.kind === 'garbled') { setHeard(e.heard); setState('garbled'); return; }
      if (e.kind === 'silent') { setAudio(null); setState('silent'); return; }
      if (e.kind === 'failed') {
        if (e.audioGone) setAudio(null);
        setState(e.permanent ? 'unconfigured' : 'error');
        setError(e.error);
        return;
      }
      setState('idle');
      setAudio(null);
      onTranscriptRef.current(e.text, e.take, e.audio);
    };
    /** The take is over: the recorder is free again if it is still this take's. */
    const end = () => {
      const wasDetached = detachedRef.current.delete(take);
      if (!wasDetached && takeRef.current === take) {
        inFlightRef.current = false;
        phaseRef.current = 'idle';
      }
    };
    return { alive, attached, emit, end };
  }, [setAudio]);

  const upload = useCallback(async (blob: Blob, meta?: TakeMeta, copy?: TakeCopy) => {
    const take = takeRef.current;
    const out = takeOut(take);
    const kept: TakeAudio = { blob, ms: meta?.capturedMs ?? 0, ...(copy ? { copy } : {}) };
    /** Settled for good: no copy may come back as an unfinished recording. A failure keeps it. */
    const settled = () => {
      if (!copy) return;
      void copy.drop();
      tapesRef.current.delete(copy as NativeTape);
    };
    // Shown as sent from here on, and kept until the words are handed over (never lost).
    setAudio(kept);
    uploadingRef.current++;
    try {
      const bytes = await blob.arrayBuffer();
      // The take is held here, so a failed transcription is simply sent again: twice more,
      // with a short wait, before the owner hears that it failed (`STT_RETRIES`).
      for (let n = 0; ; n++) {
        if (!out.alive()) return;          // unmounted or superseded meanwhile
        out.emit({ kind: 'progress', progress: null, attempt: n });
        let status: number | null = null;
        let body: {
          text?: string; error?: string; message?: string; take?: string;
          garbled?: boolean; heard?: string; cue?: { b64?: string };
        } = {};
        try {
          const res = await fetch('/api/agent/voice/stt', {
            method: 'POST',
            headers: {
              'Content-Type': 'audio/wav',
              ...(vault ? { 'X-Dreamcontext-Vault': vault } : {}),
              ...(meta ? { 'X-Dreamcontext-Take': JSON.stringify({ ...meta, attempt: n, ...takeContext(conv) }) } : {}),
            },
            body: bytes,
          });
          status = res.status;
          body = await res.json().catch(() => ({})) as typeof body;
          if (!out.alive()) return;
          if (res.ok && body.garbled === true) {
            // Understood by nobody, twice: NOTHING reaches the composer and nothing is sent.
            // The notice says so, and the phone says it aloud (owner, 2026-10-24).
            turnTrace.drop(vault, 'silent');
            settled();
            out.emit({ kind: 'garbled', heard: typeof body.heard === 'string' ? body.heard : '' });
            if (typeof body.cue?.b64 === 'string') void playCue(body.cue.b64);
            return;
          }
          if (res.ok) {
            const text = (body.text || '').trim();
            if (!text) {
              // A blank transcript is a silence the gate did not catch. Never submitted, and
              // nothing to keep: there were no words in it.
              turnTrace.drop(vault, 'silent');
              settled();
              out.emit({ kind: 'silent' });
              return;
            }
            turnTrace.mark(vault, 'stt');
            turnTrace.sttAttempts(vault, n + 1);
            settled();
            out.emit({ kind: 'done', text, ...(typeof body.take === 'string' ? { take: body.take } : {}), audio: { blob, ms: meta?.capturedMs ?? 0 } });
            return;
          }
        } catch {
          status = null;
        }
        if (n < STT_RETRIES && sttRetryable(status, body.error)) {
          await new Promise((r) => setTimeout(r, sttRetryDelayMs(n + 1)));
          continue;
        }
        if (!out.alive()) return;
        // `*_unconfigured` is PERMANENT until Settings changes — the mode degrades to text
        // and says what is missing. Everything else is this take only.
        const permanent = body.error === 'stt_unconfigured';
        turnTrace.drop(vault, 'stt_failed');
        out.emit({
          kind: 'failed', permanent,
          error: body.message || (n > 0
            ? `That take did not go through after ${n + 1} tries. Try again.`
            : 'That take did not go through. Try again.'),
        });
        return;
      }
    } finally {
      uploadingRef.current--;
      if (out.attached()) setAttempt(0);
      out.end();
    }
  }, [vault, conv, setAudio, takeOut]);

  // ── THE STREAMED TAKE (the phone; `liveTake.ts`) ────────────────────────────────────────
  // The tape (`chunksRef`) holds only what has not gone yet: every few seconds it is cut to
  // 16 kHz PCM16 and handed to the uploader, which keeps it on the phone until the Mac has it.

  /** Hand every frame not yet sent to the uploader (and to the phone's own copy). */
  const flushLive = useCallback(() => {
    const u = liveRef.current;
    const frames = chunksRef.current;
    if (!u || !frames.length) return;
    chunksRef.current = [];
    const rate = audioCtxRef.current?.sampleRate ?? rateRef.current;
    const pcm = pcm16Bytes(resample(mergeChunks(frames), rate, TARGET_SAMPLE_RATE));
    u.push(pcm);
    if (localKeptRef.current) {
      localPcmRef.current.push(pcm);
      localBytesRef.current += pcm.length;
      // Past ten minutes the phone keeps no copy: the preview and the bubble play the Mac's.
      if ((localBytesRef.current / (TARGET_SAMPLE_RATE * 2)) * 1000 > LOCAL_COPY_MAX_MS) {
        localKeptRef.current = false;
        localPcmRef.current = [];
        localBytesRef.current = 0;
      }
    }
  }, []);

  /**
   * After Send: wait for every piece to reach the Mac, then for its parts, and hand the
   * transcript (with the audio) to the composer. A take nobody understood and short enough to
   * say again is "Anlayamadım", as a short take always was.
   */
  const deliverLive = useCallback(async (u: LiveTakeUpload, blob?: Blob, after?: () => void) => {
    const take = takeRef.current;
    const out = takeOut(take);
    deliveringRef.current.add(u);
    // Shown as sent from here on: the phone's own copy, or (a long take) the Mac's file.
    const ms0 = Math.round((u.queuedBytes / (TARGET_SAMPLE_RATE * 2)) * 1000);
    setAudio(blob ? { blob, ms: ms0 } : u.ref ? { url: takeAudioUrl(u.ref, vaultRef.current), ms: ms0 } : { ms: ms0 });
    try {
      const st = await u.finish((s) => {
        if (!out.alive()) return;
        if (s.state === 'uploading') {
          out.emit({ kind: 'progress', attempt: 0, progress: { stage: 'uploading', leftMs: Math.round(Math.max(0, s.queued - s.confirmed) / (TARGET_SAMPLE_RATE * 2) * 1000) } });
        } else if (s.parts && s.parts.total > 1) {
          out.emit({ kind: 'progress', attempt: 0, progress: { stage: 'parts', done: s.parts.done, total: s.parts.total } });
        }
      });
      if (!out.alive()) return;
      if (out.attached()) { setLink(null); setProgress(null); }
      const v = vaultRef.current;
      // Written out, whatever it said: a Mac take is not offered again.
      after?.();
      if (!st) {
        turnTrace.drop(v, 'stt_failed');
        // Only the phone's own copy is left to keep (the Mac's file is gone).
        out.emit({ kind: 'failed', permanent: false, error: 'That recording is no longer on the Mac.', ...(blob ? {} : { audioGone: true }) });
        return;
      }
      if (st.garbled) {
        turnTrace.drop(v, 'silent');
        out.emit({ kind: 'garbled', heard: typeof st.heard === 'string' ? st.heard : '' });
        if (typeof st.cue?.b64 === 'string') void playCue(st.cue.b64);
        return;
      }
      const text = (st.text ?? '').trim();
      if (!text) {
        turnTrace.drop(v, 'silent');
        out.emit({ kind: 'silent' });
        return;
      }
      turnTrace.mark(v, 'stt');
      out.emit({
        kind: 'done', text, ...(st.ref ? { take: st.ref } : {}),
        audio: {
          ...(blob ? { blob } : { url: takeAudioUrl(st.ref, v) }),
          ms: st.ms,
          ...(st.failed?.length ? { failed: st.failed } : {}),
        },
      });
    } finally {
      deliveringRef.current.delete(u);
      out.end();
    }
  }, [setAudio, takeOut]);

  /** End a streamed take: the same gate as a short one, then the last pieces and the parts. */
  const finishLive = useCallback(() => {
    const durationMs = recordedMs(Date.now());
    flushLive();
    capturingRef.current = false;
    teardown();
    const u = liveRef.current;
    const verdict = judgeCapture({
      heldMs: durationMs,
      durationMs,
      frames: meteredFramesRef.current,
      peak: peakRef.current,
      floor: floorRef.current,
    });
    // The biggest allocation of the end (up to ten minutes of the phone's copy) comes BEFORE the
    // upload is let go: if it throws, `stop()`'s catch still finds the take and sends it on.
    const blob = localKeptRef.current && localPcmRef.current.length ? wavBlobOf(localPcmRef.current) : undefined;
    liveRef.current = null;
    localPcmRef.current = [];
    localBytesRef.current = 0;
    if (verdict !== 'ok' || !u) {
      // Silence or a dead input: nothing to keep, the Mac drops what it holds.
      void u?.discard();
      setLink(null);
      inFlightRef.current = false;
      phaseRef.current = 'idle';
      if (verdict !== 'too-short' && verdict !== 'silent') { setError(noSignalMessage('')); setDevice(''); }
      setState(verdict === 'too-short' || verdict === 'silent' ? verdict : 'no-signal');
      turnTrace.drop(vaultRef.current, 'silent');
      return;
    }
    phaseRef.current = 'uploading';
    setInterrupted(false);
    setState('transcribing');
    void deliverLive(u, blob);
  }, [teardown, flushLive, deliverLive]);

  /**
   * Close the tape and decide what happens to it. Called from `stop()` — there is no recorder
   * event to hang this on any more, which is a simplification: the release IS the end of the
   * take, rather than a request for one that arrives asynchronously later.
   */
  const finishTake = useCallback(() => {
    if (liveRef.current) { finishLive(); return; }
    const durationMs = recordedMs(Date.now());
    const deviceRate = audioCtxRef.current?.sampleRate ?? TARGET_SAMPLE_RATE;
    const frames = chunksRef.current;
    const device = inputRef.current?.label() ?? '';
    capturingRef.current = false;
    const wav = frames.length ? wavFromTake(frames, deviceRate) : null;
    chunksRef.current = [];
    teardown();

    // A take held past the tap window that got no frame, or only digital zeros, is a dead
    // input (`judgeCapture`), and says so with the device's name.
    const verdict = judgeCapture({
      heldMs: durationMs,
      durationMs,
      frames: meteredFramesRef.current,
      peak: peakRef.current,
      floor: floorRef.current,
    });
    if (verdict !== 'ok' || !wav) {
      // NOTHING is uploaded. Not one invented sentence reaches the agent (AC5).
      inFlightRef.current = false;
      phaseRef.current = 'idle';
      if (verdict !== 'too-short' && verdict !== 'silent') { setError(noSignalMessage(device)); setDevice(device); }
      setState(verdict === 'too-short' || verdict === 'silent' ? verdict : 'no-signal');
      turnTrace.drop(vault, 'silent');
      if (verdict === 'silent' || verdict === 'no-signal') {
        logCapture({
          verdict, source: 'webkit', device, rate: deviceRate, wallMs: durationMs, peak: peakRef.current,
          ...(Number.isFinite(floorRef.current) ? { floor: floorRef.current } : {}),
        });
      }
      return;
    }
    phaseRef.current = 'uploading';
    setState('transcribing');
    let captured = 0;
    for (const f of frames) captured += f.length;
    const meta: TakeMeta = {
      source: 'webkit',
      rate: deviceRate,
      firstSampleMs: startedAtRef.current ? startedAtRef.current - pressedAtRef.current : null,
      capturedMs: Math.round((captured / deviceRate) * 1000),
      wallMs: durationMs,
    };
    void upload(new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }), meta);
  }, [vault, teardown, upload, finishLive]);

  /** Nothing records any more: the meter and the clock stop. The tape is whoever's took it. */
  const quietTape = useCallback(() => {
    if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = 0; }
    nativeLevelOffRef.current?.();
    nativeLevelOffRef.current = null;
  }, []);

  /** The tape is off this recorder, unsettled: back to rest without a word. */
  const freeRecorder = useCallback(() => {
    takeRef.current += 1;
    tapeRef.current = null;
    quietTape();
    phaseRef.current = 'idle';
    inFlightRef.current = false;
    stopPendingRef.current = false;
    pausePendingRef.current = false;
    pausedAtRef.current = 0;
    setPaused(false);
    setElapsed(0);
    setState('idle');
  }, [quietTape]);

  /**
   * End a NATIVE take: its last samples from the shell, gated exactly as the WebKit path gates its
   * frames, then written out. The phase moves to `uploading` at once, so a second release while
   * the samples are on their way is ignored rather than ending the take twice.
   */
  const finishNativeTake = useCallback(() => {
    const tape = tapeRef.current;
    tapeRef.current = null;
    quietTape();
    phaseRef.current = 'uploading';
    const take = takeRef.current;
    void (async () => {
      const fail = (message: string) => {
        if (takeRef.current !== take) return;
        inFlightRef.current = false;
        phaseRef.current = 'idle';
        setPaused(false);
        setState('error');
        setError(message);
      };
      if (!tape) { fail('That take did not go through. Try again.'); return; }
      /** Nothing on it worth keeping: no copy stays anywhere. */
      const forget = () => { tapesRef.current.delete(tape); void tape.drop(); };
      try {
        await tape.end();
      } catch (err) {
        // The shell let go of it by itself: it is whole in the store, and the chat offers it.
        if (tape.gone) return;
        forget();
        fail(micFailureMessage(err));
        void readMicPermission().then((permission) => logCapture({ verdict: 'failed', source: 'native', permission }));
        return;
      }
      if (takeRef.current !== take) return;
      try {
        setPaused(false);
        pausedAtRef.current = 0;
        const facts = tape.facts;
        const durationMs = facts.capturedMs;
        const measured = measureLevels(tape.levels);
        const verdict = tapeVerdict(facts, measured);
        if (verdict !== 'ok') {
          // Said at once; why (the permission, the device's name) follows when the shell gives it,
          // so a slow answer never leaves the button reading "Listening" after the release.
          forget();
          inFlightRef.current = false;
          phaseRef.current = 'idle';
          if (verdict === 'no-signal') setError(noSignalMessage(null));
          setState(verdict);
          turnTrace.drop(vault, 'silent');
          if (verdict === 'too-short') return;
          const { peak, floor } = measured;
          void Promise.all([nativeInputName(), readMicPermission()]).then(([name, permission]) => {
            logCapture({
              verdict, source: 'native', device: name, permission, rate: facts.rate, openedMs: facts.openedMs,
              firstSampleMs: facts.firstSampleMs, capturedMs: durationMs, wallMs: facts.wallMs, peak, floor,
            });
            if (verdict !== 'no-signal' || takeRef.current !== take) return;
            // macOS hands an app it refuses the microphone plain zeros, not an error.
            if (micRefused(permission)) { setError(MIC_REFUSED_MESSAGE); return; }
            if (!name) return;
            setError(noSignalMessage(name));
            setDevice(name);
          });
          return;
        }
        const short = tape.samples();
        if (!short && tape.up) {
          // A long one: the store has it and writes it out in parts, as the phone's.
          setState('transcribing');
          void deliverLive(tape.up, undefined, () => { tapesRef.current.delete(tape); void tape.delivered(); });
          return;
        }
        const wav = wavFromTake([short!.samples], short!.rate);
        setState('transcribing');
        const meta: TakeMeta = {
          source: 'native',
          rate: facts.rate,
          firstSampleMs: facts.firstSampleMs,
          capturedMs: Math.round(durationMs),
          wallMs: facts.wallMs,
        };
        void upload(new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }), meta, tape);
      } catch {
        // Anything thrown here would keep the busy guard closed, and every later press refused
        // without a word, until a restart.
        fail('That take did not go through. Try again.');
      }
    })();
  }, [vault, upload, deliverLive, quietTape]);

  /** Show the tape as paused, with what it really holds on the clock. */
  const showPaused = useCallback((tape: NativeTape) => {
    if (tapeRef.current !== tape) return;
    if (!pausedAtRef.current) pausedAtRef.current = Date.now();
    quietTape();
    setElapsed(Math.floor(tape.ms / 1000));
    setPaused(true);
  }, [quietTape]);

  const pauseNative = useCallback(() => {
    const tape = tapeRef.current;
    if (phaseRef.current === 'opening') { pausePendingRef.current = true; return; }
    if (!tape || phaseRef.current !== 'recording' || pausedAtRef.current) return;
    pausedAtRef.current = Date.now();
    void tape.end().catch(() => {}).then(() => {
      if (tapeRef.current !== tape || tape.gone || phaseRef.current !== 'recording') return;
      showPaused(tape);
    });
  }, [showPaused]);

  /** The clock, the reads and the limits of a tape that records. */
  const runTape = useCallback((tape: NativeTape, max: number) => {
    let last = -1;
    tickRef.current = window.setInterval(() => {
      if (pausedAtRef.current) return;
      tape.poll();
      const ms = tape.ms;
      const s = Math.floor(ms / 1000);
      if (s !== last) { last = s; setElapsed(s); }
      // Its chat left the screen inside the app, or the limit: kept, never running unseen.
      if (ms >= max || macRef.current?.onScreen?.() === false) pauseNative();
    }, 250);
    void onNativeLevel((level) => {
      if (tapeRef.current !== tape || pausedAtRef.current) return;
      onLevelRef.current?.(level);
      tape.poll();
    }).then((off) => {
      if (tapeRef.current !== tape || phaseRef.current !== 'recording' || pausedAtRef.current) { off(); return; }
      nativeLevelOffRef.current?.();
      nativeLevelOffRef.current = off;
    });
  }, [pauseNative]);

  /**
   * Open (or claim) a NATIVE take. The hotkey's take has been listening since the press; the
   * elapsed clock starts there too, so the readout tells the truth about what is on tape.
   */
  const startNativeTake = useCallback((take: number, hotkey: boolean) => {
    const box = macRef.current;
    const reads = nativeTapeReady();
    const v = vaultRef.current;
    const tape = new NativeTape({
      shell: reads ? readingShell : endOnlyShell(),
      // Opened in the store at the press, waited for by nobody.
      up: reads ? new LiveTakeUpload({
        vault: v, conv: convRef.current ?? null, ui: takeContext(convRef.current).ui, mac: { box: box?.box ?? '', fresh: box?.fresh ?? false },
      }) : null,
      owner: ownerRef.current, vault: v,
    });
    const max = reads ? PHONE_LONG_TAKE_MS : END_ONLY_MAX_MS;
    tapeRef.current = tape;
    tapesRef.current.add(tape);
    setLimit(max / 1000);
    tape.onEnded = () => showPaused(tape);
    tape.onGone = () => { tapesRef.current.delete(tape); if (takeRef.current === take) freeRecorder(); };
    // A long paused take is played from the store, once all of it is there.
    tape.onSaved = () => {
      if (tapeRef.current === tape && !tape.whole && tape.up) setLink({ savedMs: Math.round((tape.up.confirmed / (TARGET_SAMPLE_RATE * 2)) * 1000), offline: false });
    };
    void (async () => {
      const cancelled = () => takeRef.current !== take;
      const failed = (message: string) => {
        tapesRef.current.delete(tape);
        void tape.drop();
        if (cancelled()) return;
        tapeRef.current = null;
        inFlightRef.current = false;
        phaseRef.current = 'idle';
        setState('error');
        setError(message);
      };
      let begun: { sinceMs: number } | null;
      try {
        begun = await tape.begin(!reads && !hotkey ? { pressedAt: pressedAtRef.current } : {});
      } catch (err) {
        failed(micFailureMessage(err));
        return;
      }
      if (cancelled()) return;
      if (!begun) { failed('This system cannot record audio.'); return; }
      startedAtRef.current = Date.now() - begun.sinceMs;
      phaseRef.current = 'recording';
      if (stopPendingRef.current) {
        // Released before the claim landed. The shell has been recording since the press, so
        // this is a whole take, not a cancelled one: end it now.
        stopPendingRef.current = false;
        finishNativeTake();
        return;
      }
      setState('recording');
      runTape(tape, max);
      if (pausePendingRef.current) { pausePendingRef.current = false; pauseNative(); }
    })();
  }, [finishNativeTake, runTape, showPaused, pauseNative, freeRecorder]);


  const start = useCallback((o?: { hotkey?: boolean }) => {
    // The busy guard, at its source. A second press while a take is unresolved is REFUSED,
    // never queued: two `fill textarea → submit` paths racing is how an async transcript ends
    // up overwriting something the owner typed by hand while waiting (AC3f).
    // One exception: a take that has been OPENING for a beat (a device that never answered,
    // `pressWhileOpening`) is given up, and this press starts afresh rather than being refused
    // for good.
    if (inFlightRef.current) {
      if (phaseRef.current !== 'opening' || nativeTakeRef.current
        || pressWhileOpening(Date.now() - pressedAtRef.current) === 'refuse') return;
      giveUpOpening();
    }
    inFlightRef.current = true;
    // The cue's context, inside the gesture and before the native path returns early: by the
    // time a take comes back garbled the gesture is long gone (`cuePlayer.ts`).
    unlockCue();
    const take = ++takeRef.current;
    phaseRef.current = 'opening';
    setError('');
    setHeard('');
    setDevice('');
    setAudio(null);
    setElapsed(0);
    peakRef.current = 0;
    floorRef.current = Infinity;
    meteredFramesRef.current = 0;
    chunksRef.current = [];
    pressedAtRef.current = Date.now();
    startedAtRef.current = 0;
    pausedAtRef.current = 0;
    pausedMsRef.current = 0;
    setPaused(false);
    liveRef.current = null;
    localPcmRef.current = [];
    localBytesRef.current = 0;
    localKeptRef.current = true;
    levelsRef.current = [];
    setLink(null);
    setProgress(null);
    setInterrupted(false);
    setLimit(maxMsRef.current ? maxMsRef.current / 1000 : null);
    stopPendingRef.current = false;
    pausePendingRef.current = false;
    nativeTakeRef.current = nativeMicReady();

    // ── THE DESKTOP RECORDS NATIVELY ─────────────────────────────────────────────────────
    // No AudioContext, no getUserMedia: the shell's take (`nativeMic.ts`) — already running
    // since the hotkey press, when there was one. Only once the shell has PROVEN it can (the
    // mount-time probe); until then, and in a browser, the WebKit path below.
    if (nativeTakeRef.current) {
      startNativeTake(take, o?.hotkey === true);
      return;
    }

    // ── THE METER'S CONTEXT IS BUILT HERE, INSIDE THE GESTURE ────────────────────────────
    // Synchronously, in the same tick as the pointerdown — exactly like `SpeechQueue.unlock`
    // a few files over, and for the same rule: WebKit only starts an AudioContext for a real
    // user gesture. Built after `await getUserMedia` instead, it starts (and stays)
    // `suspended`, its analyser hands back a buffer of ZEROES, and the silence gate then
    // refuses every take however loudly it was spoken. That was the whole of "nothing was
    // heard in that take" — the microphone was fine; the meter was asleep.
    // 16 kHz ASKED FOR FIRST: the platform's own resampler is better than ours, and where it
    // obliges, `wavEncoder.resample` becomes a no-op for the whole take. A rate a device
    // cannot serve THROWS here rather than degrading, so the plain constructor is the second
    // attempt and not a nicety.
    try {
      let ctx: AudioContext;
      try {
        ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
      } catch {
        ctx = new AudioContext();
      }
      audioCtxRef.current = ctx;
      rateRef.current = ctx.sampleRate;
      keepRunning(ctx);
    } catch {
      audioCtxRef.current = null;
    }

    // The opening's deadline (`openingVerdict`): never a take stuck in `opening` for good.
    const watchOpening = (wait: number) => window.setTimeout(() => {
      if (takeRef.current !== take || phaseRef.current !== 'opening') return;
      void readPhoneMicPermission().then((permission) => {
        if (takeRef.current !== take || phaseRef.current !== 'opening') return;
        if (openingVerdict(permission, Date.now() - pressedAtRef.current) === 'wait') { watchOpening(OPEN_STALL_MS); return; }
        giveUpOpening();
        setState('error');
        setError(OPEN_FAILED_MESSAGE);
        recordPhoneEvent('mic', '', { reason: 'stalled' });
      });
    }, wait);
    watchOpening(OPEN_STALL_MS);

    void (async () => {
      /** True once `stop()` cancelled this take while the device was still opening. */
      const cancelled = () => takeRef.current !== take;

      // The context first: it was opened in the gesture, and without one there is nothing to
      // wire a stream to, so the device is never opened for nothing.
      const ctx = audioCtxRef.current;
      if (!ctx) {
        teardown();
        if (cancelled()) return;
        inFlightRef.current = false;
        phaseRef.current = 'idle';
        setState('error');
        setError('This system cannot record audio.');
        return;
      }
      /** The node the CURRENT stream feeds; swapped when the input is re-opened. */
      let source: MediaStreamAudioSourceNode | null = null;

      let input: LiveInput | null;
      try {
        // The default input, with the constraint fallback, kept alive for this take: when its
        // track ends (headphones out, lid closed, the Mac slept) the CURRENT default is opened
        // in its place and wired into the same graph (`micInput.ts`).
        input = await openLiveInput(navigator.mediaDevices, {
          constraints: MIC,
          live: () => takeRef.current === take,
          // iOS handed over a dead track (`micInput.ts`): logged on the phone as evidence.
          onEndedOnArrival: () => recordPhoneEvent('mic', '', { reason: 'ended' }),
          onReplace: (next) => {
            const tap = tapRef.current;
            if (!tap) return;
            try { source?.disconnect(); } catch { /* already gone */ }
            source = ctx.createMediaStreamSource(next);
            source.connect(tap);
            keepRunning(ctx);
          },
        });
      } catch {
        if (cancelled()) return;
        teardown();
        inFlightRef.current = false;
        phaseRef.current = 'idle';
        setState('error');
        setError('The microphone is not available. Check the permission in System Settings.');
        return;
      }
      // Null: released while the OS permission dialog was up. Its tracks are already stopped,
      // and `inputRef` was deliberately never assigned: a later take's teardown must not be
      // the thing that closes a stream belonging to a take that no longer exists.
      if (!input) return;
      inputRef.current = input;

      // ── The tape and the meter, on ONE node ─────────────────────────────────────────
      // The context was opened in the gesture (see `start`'s head); it is only WIRED here,
      // once there is a stream to wire to. Every frame is both recorded and measured, so the
      // gate can never disagree with what was captured — the failure this replaced was
      // exactly that disagreement.
      // A context left `interrupted` or `suspended` (a sleep, a route change) delivers
      // silence: resumed now, and again whenever it leaves `running` during the take.
      keepRunning(ctx);
      ctx.onstatechange = () => { if (capturingRef.current) keepRunning(ctx); };

      try {
        source = ctx.createMediaStreamSource(input.stream);
        // ~85 ms of audio whatever rate the context ended up at: small enough that a short
        // take still gets several frames, large enough not to spend the take in callback
        // overhead. Sized from the rate rather than hardcoded, because the context above now
        // asks for 16 kHz and a fixed 4096 would be 256 ms there.
        const slice = sliceFor(ctx.sampleRate);
        const tap = ctx.createScriptProcessor(frameSizeFor(ctx.sampleRate), 1, 1);
        tapRef.current = tap;
        tap.onaudioprocess = (e) => {
          if (!capturingRef.current) return;
          if (skipFrameRef.current) { skipFrameRef.current = false; return; }
          const frame = e.inputBuffer.getChannelData(0);
          // COPIED: the buffer belongs to the graph and is reused for the next callback.
          chunksRef.current.push(new Float32Array(frame));
          const level = rmsOf(frame);
          peakRef.current = Math.max(peakRef.current, level);
          floorRef.current = Math.min(floorRef.current, level);
          meteredFramesRef.current += 1;
          if (liveRef.current) levelsRef.current.push(level);
          // ── THE LIVE METER, AND WHY IT IS A CALLBACK RATHER THAN STATE ────────────────
          // The meter is the mode's trust signal: a take that heard nothing must LOOK
          // different from one that was never recorded. But publishing a level through
          // React state would re-render the whole composer ~47 times a second, so the level
          // leaves through a ref'd callback and is drawn to a canvas instead.
          //
          // One callback per 1024 samples rather than per frame: 4096 at 48 kHz is ~85 ms,
          // which is ~12 Hz — visibly steppy. Quartering it gives ~47 Hz, and each value is
          // still a REAL measurement of that slice, not an interpolation.
          const onLevel = onLevelRef.current;
          if (onLevel) for (const level of levelSlices(frame, slice)) onLevel(level);
        };
        source.connect(tap);
        // A ScriptProcessor only runs while it is connected to the destination, so it is —
        // through a gain of ZERO. Without the mute, the owner hears themselves.
        const mute = ctx.createGain();
        mute.gain.value = 0;
        tap.connect(mute);
        mute.connect(ctx.destination);
      } catch {
        teardown();
        if (cancelled()) return;
        inFlightRef.current = false;
        phaseRef.current = 'idle';
        setState('error');
        setError('This system cannot record audio.');
        return;
      }

      if (streamRef.current) {
        // The take goes to the Mac while it is recorded (owner 2026-12-05, rule isme3ydlzb).
        const u = new LiveTakeUpload({ vault: vaultRef.current, conv: convRef.current ?? null, ui: takeContext(convRef.current).ui });
        u.onState = (st) => {
          if (liveRef.current !== u) return;
          setLink({ savedMs: Math.round((st.confirmed / (TARGET_SAMPLE_RATE * 2)) * 1000), offline: st.offline });
        };
        liveRef.current = u;
        setLink({ savedMs: 0, offline: false });
      }
      startedAtRef.current = Date.now();
      capturingRef.current = true;
      phaseRef.current = 'recording';
      setState('recording');
      let refreshed = false;
      tickRef.current = window.setInterval(() => {
        const ms = recordedMs(Date.now());
        // Once a take: a muted headset looks the same and would be re-opened for ever.
        if (!refreshed && !pausedAtRef.current && inputIsDead({
          recordedMs: ms, frames: meteredFramesRef.current, peak: peakRef.current, deadPeak: DEAD_PEAK,
        })) {
          refreshed = true;
          inputRef.current?.refresh();
        }
        setElapsed(Math.floor(ms / 1000));
        if (liveRef.current) {
          const rate = audioCtxRef.current?.sampleRate ?? TARGET_SAMPLE_RATE;
          let pending = 0;
          for (const f of chunksRef.current) pending += f.length;
          if ((pending / rate) * 1000 >= LIVE_CHUNK_MS) flushLive();
        }
        if (maxMsRef.current && ms >= maxMsRef.current && !pausedAtRef.current) {
          if (atMaxRef.current === 'pause') pauseRef.current();
          else stopRef.current();
        }
      }, 250);
    })();
  }, [teardown, finishTake, startNativeTake, flushLive, setAudio, giveUpOpening]);

  const stop = useCallback(() => {
    const verdict = stopVerdict(phaseRef.current);
    if (verdict === 'ignore') return;
    // The release: a voice turn of the notch starts its clock here (lib/voice/turnTrace.ts).
    if (verdict !== 'cancel' || nativeTakeRef.current) turnTrace.arm(vault);
    if (verdict === 'cancel' && nativeTakeRef.current) {
      // Native: the shell is already recording (since the hotkey press, for a hotkey take), so a
      // release while the claim is in flight ENDS the take rather than throwing the words away.
      stopPendingRef.current = true;
      return;
    }
    if (verdict === 'cancel') {
      // Released before the device finished opening. CANCEL the take rather than merely
      // freeing the guard: bumping the token makes the coroutine unwind at its next check and
      // stop the stream it may already hold, instead of going on to start a recorder that
      // nothing can ever stop.
      takeRef.current += 1;
      phaseRef.current = 'idle';
      teardown();
      inFlightRef.current = false;
      // A release inside the tap window is a tap, and says so (one word and a nudge); a long
      // press the device never opened for (a permission sheet) just goes back to rest.
      setState(Date.now() - pressedAtRef.current < MIN_TAKE_MS ? 'too-short' : 'idle');
      return;
    }
    if (tapeRef.current) { finishNativeTake(); return; }
    try {
      finishTake();
    } catch {
      // Closing the tape threw (out of memory on a long take, an engine quirk). The recorder must
      // still leave `recording`: a Stop that throws every time is the stuck recorder again. A
      // streamed take's pieces are on their way to the Mac and go on there; anything else says so.
      teardown();
      const u = liveRef.current;
      liveRef.current = null;
      if (u) {
        phaseRef.current = 'uploading';
        setState('transcribing');
        void deliverLive(u);
        return;
      }
      phaseRef.current = 'idle';
      inFlightRef.current = false;
      setState('error');
      setError('That take did not go through. Try again.');
    }
  }, [vault, teardown, finishTake, finishNativeTake, deliverLive]);
  stopRef.current = stop;

  const cancel = useCallback(() => {
    if (phaseRef.current === 'idle') return;
    const tape = tapeRef.current;
    if (tape) {
      tapesRef.current.delete(tape);
      void tape.drop();
      freeRecorder();
      return;
    }
    // A native take being written out is no longer the recorder's to throw away.
    if (nativeTakeRef.current) return;
    takeRef.current += 1;
    phaseRef.current = 'idle';
    teardown();
    // A streamed take thrown away: nothing more goes, the Mac drops what it holds.
    const u = liveRef.current;
    liveRef.current = null;
    void u?.discard();
    localPcmRef.current = [];
    setLink(null);
    setInterrupted(false);
    inFlightRef.current = false;
    pausedAtRef.current = 0;
    setPaused(false);
    setElapsed(0);
    setState('idle');
  }, [teardown, freeRecorder]);

  const pause = useCallback(() => {
    if (nativeTakeRef.current) { pauseNative(); return; }
    if (phaseRef.current !== 'recording' || pausedAtRef.current) return;
    capturingRef.current = false;
    pausedAtRef.current = Date.now();
    setPaused(true);
    // What was recorded goes now, so the preview (and the Mac) holds all of it.
    flushLive();
  }, [flushLive, pauseNative]);
  pauseRef.current = pause;

  const resume = useCallback(() => {
    if (phaseRef.current !== 'recording' || !pausedAtRef.current) return;
    const tape = tapeRef.current;
    if (tape) {
      const max = nativeTapeReady() ? PHONE_LONG_TAKE_MS : END_ONLY_MAX_MS;
      if (tape.ms >= max - 1000) return;
      const take = takeRef.current;
      void tape.begin(nativeTapeReady() ? {} : { pressedAt: Date.now() }).then((begun) => {
        if (!begun || takeRef.current !== take || tapeRef.current !== tape) return;
        setError('');
        pausedAtRef.current = 0;
        setPaused(false);
        setLink(null);
        runTape(tape, max);
      }, (err) => {
        // Still paused, with all of it: he is told why it did not go on.
        if (takeRef.current === take) setError(micFailureMessage(err));
      });
      return;
    }
    if (maxMsRef.current && recordedMs(Date.now()) >= maxMsRef.current) return;
    pausedMsRef.current += Date.now() - pausedAtRef.current;
    pausedAtRef.current = 0;
    // The graph's next buffer was filled during the pause: it is dropped, never put on the tape.
    skipFrameRef.current = true;
    capturingRef.current = true;
    const ctx = audioCtxRef.current;
    if (ctx) keepRunning(ctx);
    setPaused(false);
    setInterrupted(false);
  }, [runTape]);

  const preview = useCallback((bars = 48): TakePreview | null => {
    const tape = tapeRef.current;
    if (tape) {
      const ms = Math.round(tape.facts.capturedMs);
      if (!ms) return null;
      const peaks = levelPeaks(tape.levels, bars);
      const short = tape.samples();
      if (short) return { blob: new Blob([wavFromTake([short.samples], short.rate) as unknown as BlobPart], { type: 'audio/wav' }), ms, peaks };
      return tape.up?.settled && tape.ref ? { url: takeAudioUrl(tape.ref, vaultRef.current), ms, peaks } : { ms, peaks };
    }
    const u = liveRef.current;
    if (u) {
      // A streamed take: the phone's copy (and what has not gone yet), or past ten minutes the
      // Mac's. The bars come from one level per frame, kept for the whole take.
      const rate = audioCtxRef.current?.sampleRate ?? TARGET_SAMPLE_RATE;
      const pend = chunksRef.current.length ? pcm16Bytes(resample(mergeChunks(chunksRef.current), rate, TARGET_SAMPLE_RATE)) : null;
      const bytes = u.queuedBytes + (pend?.length ?? 0);
      if (!bytes) return null;
      const ms = Math.round((bytes / (TARGET_SAMPLE_RATE * 2)) * 1000);
      const peaks = levelPeaks(levelsRef.current, bars);
      if (localKeptRef.current) return { blob: wavBlobOf(pend ? [...localPcmRef.current, pend] : localPcmRef.current), ms, peaks };
      return u.ref ? { url: takeAudioUrl(u.ref, vaultRef.current), ms, peaks } : { ms, peaks };
    }
    const frames = chunksRef.current;
    const rate = audioCtxRef.current?.sampleRate ?? TARGET_SAMPLE_RATE;
    if (!frames.length) return null;
    let captured = 0;
    for (const f of frames) captured += f.length;
    const wav = wavFromTake(frames, rate);
    return {
      blob: new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }),
      ms: Math.round((captured / rate) * 1000),
      peaks: tapePeaks(frames, bars),
    };
  }, []);

  // iOS stops the microphone when the app leaves the screen: the take is paused there (what
  // was recorded is kept and already on its way) and the recorder says so in one line. The
  // connection coming back, or the app coming to the front, sends what waits at once.
  useEffect(() => {
    if (!stream) return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        if (liveRef.current && phaseRef.current === 'recording' && !pausedAtRef.current) {
          pauseRef.current();
          setInterrupted(true);
        }
      } else {
        liveRef.current?.nudge();
        for (const u of deliveringRef.current) u.nudge();
        recoveredRef.current?.nudge();
      }
    };
    const onOnline = () => { liveRef.current?.nudge(); for (const u of deliveringRef.current) u.nudge(); recoveredRef.current?.nudge(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onVis);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onVis);
      window.removeEventListener('online', onOnline);
    };
  }, [stream]);

  // A take this phone left unfinished (a reload, iOS killing the app): its unsent pieces go at
  // once, and the composer offers it (send or delete; nothing goes without the arrow). Only its
  // own chat's composer offers it, and only one (claimed): never twice, never into another chat.
  // Once it is settled the next one waiting for this chat is offered (`recoveryTick`).
  const [recoveryTick, setRecoveryTick] = useState(0);
  // A take left mid-recording in this page is offered once all of it is on the Mac.
  useEffect(() => {
    if (!stream) return undefined;
    const fn = () => setRecoveryTick((n) => n + 1);
    window.addEventListener(LIVE_TAKE_RELEASED, fn);
    return () => window.removeEventListener(LIVE_TAKE_RELEASED, fn);
  }, [stream]);
  useEffect(() => {
    if (!stream) return;
    const p = pendingLiveTakeFor(vault, conv ?? null);
    if (!p || !claimLiveTake(p.ref)) return;
    let gone = false;
    let adopted: LiveTakeUpload | null = null;
    void (async () => {
      const u = await LiveTakeUpload.resume(p);
      if (gone) { u.halt(); return; }
      const st = await u.status();
      if (gone) { u.halt(); return; }
      // Gone on the Mac: its record is dropped; look at the next one.
      if (st === 'gone') { u.halt(); setRecoveryTick((n) => n + 1); return; }
      adopted = u;
      recoveredRef.current = u;
      const bytes = Math.max(st?.bytes ?? 0, u.queuedBytes);
      setRecovered({ ms: Math.round((bytes / (TARGET_SAMPLE_RATE * 2)) * 1000) });
    })();
    return () => {
      gone = true;
      // Still on offer (not sent, not thrown away): halted and released for the next mount.
      if (!adopted || recoveredRef.current === adopted) {
        recoveredRef.current?.halt();
        recoveredRef.current = null;
        setRecovered(null);
        releaseLiveTake(p.ref);
      }
    };
  }, [stream, vault, conv, recoveryTick]);

  // THE DESKTOP APP'S UNFINISHED RECORDING: one this chat lost (the app was quit, the window or the
  // chat closed, the page reloaded). The store has it whole; the chat offers it, and nothing goes
  // without Send. One composer of a page offers it; another window may too, the first press wins.
  const offeredRef = useRef<MacTake | null>(null);
  const [offerTick, setOfferTick] = useState(0);
  const macBox = mac?.box;
  const macFresh = mac?.fresh ?? false;
  useEffect(() => {
    if (!macBox) return undefined;
    const again = () => setOfferTick((n) => n + 1);
    window.addEventListener(MAC_TAKE_KEPT, again);
    return () => window.removeEventListener(MAC_TAKE_KEPT, again);
  }, [macBox]);
  useEffect(() => {
    if (!macBox) return undefined;
    let left = false;
    let mine: string | null = null;
    void (async () => {
      if (!await probeNativeMic()) return;
      // What the page before this one still had running is on disk once this answers.
      await announcePage();
      const takes = await listMacTakes(vault, macBox, macFresh);
      if (left) return;
      const carried = macRef.current?.carried?.();
      const next = takes.find((x) => !carried?.has(x.ref) && claimLiveTake(x.ref));
      if (!next) return;
      mine = next.ref;
      offeredRef.current = next;
      setRecovered({ ms: next.ms });
    })();
    return () => {
      left = true;
      if (!mine) return;
      // One he pressed Send or Delete on is let go by that press, when it is done.
      if (offeredRef.current?.ref !== mine) return;
      releaseLiveTake(mine);
      offeredRef.current = null;
      setRecovered(null);
    };
  }, [vault, macBox, macFresh, offerTick]);

  // Leaving with a Mac take in hand, recorded, paused or not written out yet: the shell writes what
  // the store does not have and lets go of it, and its chat offers it when it is back.
  useEffect(() => () => {
    tapeRef.current = null;
    for (const tape of tapesRef.current) void tape.keep();
    tapesRef.current.clear();
  }, []);

  // Leaving the page never deletes a take: every loop stops and the next launch picks it up.
  // A take still being RECORDED when its chat is left (2026-12-13) keeps all of it: the tape not
  // yet cut goes on, its pieces reach the Mac, and its chat offers it again (`LiveTakeUpload.leave`).
  // The tape survives `teardown` (run by the effect above), which only drops the device.
  useEffect(() => () => {
    const recording = liveRef.current;
    if (recording) {
      try { flushLive(); } catch { /* what was cut before still goes */ }
      liveRef.current = null;
      recording.leave();
    }
    for (const u of deliveringRef.current) u.halt();
    detachedRef.current.clear();
  }, [flushLive]);

  /** Take the offered recording for Send or Delete. Null: it is not to be had now. */
  const takeOffer = useCallback(async (): Promise<MacTake | null> => {
    const take = offeredRef.current;
    const box = macRef.current?.box;
    if (!take || !box) return null;
    offeredRef.current = null;
    setRecovered(null);
    const got = await claimMacTake(take, vaultRef.current, box);
    if (got) return take;
    // Another window was first, or the store did not answer: asked again, what is still free shows.
    settleOffer(take.ref);
    return null;
  }, []);

  const sendRecovered = useCallback(() => {
    if (offeredRef.current) {
      if (inFlightRef.current) return;
      const v = vaultRef.current;
      inFlightRef.current = true;
      const take = ++takeRef.current;
      phaseRef.current = 'uploading';
      void takeOffer().then((offer) => {
        if (takeRef.current !== take) return;
        if (!offer) { inFlightRef.current = false; phaseRef.current = 'idle'; return; }
        setError('');
        setHeard('');
        setState('transcribing');
        const u = LiveTakeUpload.stored(offer.ref, Math.round((offer.ms / 1000) * TARGET_SAMPLE_RATE) * 2, { vault: v, box: macRef.current?.box ?? '' });
        void deliverLive(u, undefined, () => { void deliveredMacTake(offer.ref, v); }).finally(() => settleOffer(offer.ref));
      });
      return;
    }
    const u = recoveredRef.current;
    if (!u || inFlightRef.current) return;
    recoveredRef.current = null;
    setRecovered(null);
    inFlightRef.current = true;
    takeRef.current += 1;
    phaseRef.current = 'uploading';
    setError('');
    setHeard('');
    setState('transcribing');
    void deliverLive(u).finally(() => setRecoveryTick((n) => n + 1));
  }, [deliverLive, takeOffer]);

  const dropRecovered = useCallback(() => {
    if (offeredRef.current) {
      const v = vaultRef.current;
      void takeOffer().then(async (offer) => {
        if (!offer) return;
        await deleteMacTake(offer.ref, v);
        settleOffer(offer.ref);
      });
      return;
    }
    const u = recoveredRef.current;
    recoveredRef.current = null;
    setRecovered(null);
    void u?.discard().finally(() => setRecoveryTick((n) => n + 1));
  }, [takeOffer]);

  /** A failed take's own copy, written out again as a new take (the same `/stt` path and retries). */
  const retry = useCallback((a: TakeAudio): boolean => {
    if (inFlightRef.current || !a.blob || !canRetryTake(a, phoneRef.current)) return false;
    inFlightRef.current = true;
    takeRef.current += 1;
    phaseRef.current = 'uploading';
    setError('');
    setHeard('');
    setState('transcribing');
    void upload(a.blob, { source: 'webkit', rate: TARGET_SAMPLE_RATE, firstSampleMs: null, capturedMs: a.ms, wallMs: a.ms }, a.copy);
    return true;
  }, [upload]);

  const detach = useCallback((listener: (e: TakeEvent) => void): boolean => {
    // Only a take being written out: a recording, an opening mic or a resolved take stays here.
    if (phaseRef.current !== 'uploading' || !inFlightRef.current) return false;
    const take = takeRef.current;
    if (detachedRef.current.has(take)) return false;
    detachedRef.current.set(take, listener);
    // The recorder is free: the box says nothing more about this take, the mic opens a new one.
    // The take keeps its number, so a new one (`start` moves `takeRef` on) never cuts it off.
    inFlightRef.current = false;
    phaseRef.current = 'idle';
    setAudio(null);
    setProgress(null);
    setLink(null);
    setAttempt(0);
    setError('');
    setHeard('');
    setState('idle');
    return true;
  }, [setAudio]);

  const now = useCallback((): TakeLive => ({
    phase: phaseRef.current, paused: pausedAtRef.current !== 0 || pausePendingRef.current,
  }), []);

  return {
    now,
    audio,
    retry,
    detach,
    link,
    progress,
    interrupted,
    recovered,
    sendRecovered,
    dropRecovered,
    state,
    attempt,
    elapsed,
    busy: state === 'recording' || state === 'transcribing',
    error,
    heard,
    device,
    start,
    stop,
    cancel,
    limit,
    atLimit: limit !== null && paused && elapsed >= limit - 1,
    paused,
    pause,
    resume,
    preview,
  };
}

/** A press on an unfinished recording is done with it: whatever is still free is offered. */
function settleOffer(ref: string): void {
  releaseLiveTake(ref);
  window.dispatchEvent(new Event(MAC_TAKE_KEPT));
}

/** The language-context half of the take header: the conversation (shape-checked again by the
 *  server) and the device's UI language — the OS language the owner reads, which says more
 *  about what they speak than the app's own, English-by-default locale. */
function takeContext(conv: string | null | undefined): { conv?: string; ui?: string } {
  const ui = typeof navigator !== 'undefined' ? navigator.language : '';
  return { ...(conv && /^[\w-]{1,64}$/.test(conv) ? { conv } : {}), ...(ui ? { ui } : {}) };
}
