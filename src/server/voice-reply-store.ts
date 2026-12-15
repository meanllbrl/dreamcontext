/**
 * An agent's spoken answer in the app chat (a `dream-voice` block), made ONCE and kept
 * (owner 2026-12-12: "Sesli mesaj bana sesli mesaj olarak gelmiyor. Dinleyemiyorum.").
 *
 * The block's text is spoken by `speakSummary` (the same model chain, voice, redaction and
 * `ttsGate` slots the Telegram voice uses) and the WAV is stored under
 * `~/.dreamcontext/voice-replies/<id>.wav`, `id` being the first 32 hex of the text's SHA-256.
 * Every later open, on the Mac or the phone, plays the stored file: nothing is spoken twice.
 * Two requests for the same text while it is being made share the one synthesis.
 *
 * The id is derived from the text, never taken from a path: a request names only text (POST) or
 * a 32-hex id (GET), so no request reaches a file outside this folder.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PCM16_SAMPLE_RATE } from '../lib/voice/wav.js';
import { speakSummary, type SpeakSummaryResult } from './voice-speak.js';

export type VoiceReplyFail = Exclude<SpeakSummaryResult, { ok: true }>['reason'];
export type VoiceReply = { ok: true; id: string; ms: number } | { ok: false; reason: VoiceReplyFail };

const WAV_HEADER_BYTES = 44;
const ID_RE = /^[0-9a-f]{32}$/;

export function voiceRepliesDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'voice-replies');
}

export function voiceReplyId(text: string): string {
  return createHash('sha256').update(text.trim()).digest('hex').slice(0, 32);
}

/** The stored WAV of an id, or null (a bad id, or not made yet). */
export function voiceReplyPath(id: string, home?: string): string | null {
  if (!ID_RE.test(id)) return null;
  const p = join(voiceRepliesDir(home), `${id}.wav`);
  return existsSync(p) ? p : null;
}

function msOf(path: string): number {
  const bytes = Math.max(0, statSync(path).size - WAV_HEADER_BYTES);
  return Math.round((bytes / 2 / PCM16_SAMPLE_RATE) * 1000);
}

/** What is stored for this text, without making anything. */
export function storedVoiceReply(text: string, home?: string): { id: string; ms: number } | null {
  const id = voiceReplyId(text);
  const p = voiceReplyPath(id, home);
  return p ? { id, ms: msOf(p) } : null;
}

const inFlight = new Map<string, Promise<VoiceReply>>();

export interface MakeVoiceReplyOpts {
  home?: string;
  signal?: AbortSignal;
  speak?: (text: string, signal?: AbortSignal) => Promise<SpeakSummaryResult>;
}

/** The stored voice of this text, made now if it is not stored yet. */
export function makeVoiceReply(text: string, opts: MakeVoiceReplyOpts = {}): Promise<VoiceReply> {
  const have = storedVoiceReply(text, opts.home);
  if (have) return Promise.resolve({ ok: true, ...have });
  const id = voiceReplyId(text);
  const running = inFlight.get(id);
  if (running) return running;
  const run = (async (): Promise<VoiceReply> => {
    const speak = opts.speak ?? ((t: string, signal?: AbortSignal) => speakSummary(t, { format: 'wav', signal, ...(opts.home ? { home: opts.home } : {}) }));
    let r: SpeakSummaryResult;
    try {
      r = await speak(text, opts.signal);
    } catch (err) {
      // Never the text (it may be private): the id and the error's own message, to trace a failure.
      console.warn(`[voice-reply] ${id}: ${err instanceof Error ? err.message : String(err)}`);
      r = { ok: false, reason: 'failed' };
    }
    if (!r.ok) return { ok: false, reason: r.reason };
    if (!r.wav?.length) return { ok: false, reason: 'failed' };
    const dir = voiceRepliesDir(opts.home);
    mkdirSync(dir, { recursive: true });
    const final = join(dir, `${id}.wav`);
    const tmp = `${final}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, r.wav);
    renameSync(tmp, final);
    return { ok: true, id, ms: msOf(final) };
  })();
  inFlight.set(id, run);
  void run.finally(() => { if (inFlight.get(id) === run) inFlight.delete(id); });
  return run;
}
