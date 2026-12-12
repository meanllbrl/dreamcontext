/**
 * The server half of J.A.R.V.I.S mode: the key store, the model resolver, the caps, and the
 * two audio routes' posture.
 *
 * The criteria these stand behind:
 *   AC12 — the caps hold when the client is bypassed (a direct POST past the cap is refused).
 *   AC13 — no OpenRouter error body reaches the client, and the key appears in nothing.
 *   AC14 — no key degrades to text and SAYS what is missing; one failed take is retryable.
 *   AC3b — model ids are resolved from the catalogue; a rename is a clear config error.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setPressureReader, stopWhisperServer } from '../../src/lib/voice/whisper.js';
import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough, Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  readVoiceConfig, writeVoiceConfig, voiceConfigPath, voiceApiKey, voiceStatus, DEFAULT_VOICE,
} from '../../src/lib/voice/config.js';
import {
  resolveModel, clearModelCache, redactKey, MODEL_PREFERENCES, FISH_MALE_VOICE,
} from '../../src/lib/voice/openrouter.js';
import {
  VoiceGate, sttGate, ttsGate, MAX_STT_BYTES, MAX_TTS_CHARS,
} from '../../src/lib/voice/limits.js';
import {
  normalizeSpeech, SPEECH_TARGET_RMS, SPEECH_PEAK_CEILING, MAX_SPEECH_GAIN,
} from '../../src/lib/voice/wav.js';
import {
  handleVoiceStt, handleVoiceTts, handleVoiceStatus, handleVoiceConfigPut, isWav, clearDirectCooldown, clearStickyFallback,
  JARVIS_INSTRUCTIONS, JARVIS_FEWSHOT,
} from '../../src/server/routes/agent-voice.js';

// ── harness ──────────────────────────────────────────────────────────────────────────────

function makeRes() {
  let statusCode = 0;
  let headers: Record<string, string | number> = {};
  const chunks: Buffer[] = [];
  const sink = new PassThrough();
  sink.on('data', (c: Buffer) => { chunks.push(Buffer.from(c)); });
  const res = Object.assign(sink, {
    setHeader(name: string, value: string) { headers[name] = value; },
    writeHead(code: number, hdrs?: Record<string, string | number>) {
      statusCode = code;
      headers = { ...headers, ...(hdrs ?? {}) };
      return res;
    },
    get headersSent() { return statusCode !== 0; },
  }) as unknown as ServerResponse;
  const raw = () => (chunks.length ? Buffer.concat(chunks) : undefined);
  return {
    res,
    status: () => statusCode,
    header: (n: string) => headers[n],
    raw,
    body: () => {
      const buf = raw();
      if (buf === undefined) return undefined;
      try { return JSON.parse(buf.toString('utf-8')); } catch { return buf.toString('utf-8'); }
    },
  };
}

/** A request whose body is `payload` — a real stream, since the STT route caps per chunk. */
function makeReq(payload: Buffer | string = '', headers: Record<string, string> = {}): IncomingMessage {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const stream = Readable.from(buf.length ? [buf] : []) as unknown as IncomingMessage;
  (stream as unknown as { headers: Record<string, string> }).headers = headers;
  (stream as unknown as { method: string }).method = 'POST';
  (stream as unknown as { url: string }).url = '/api/agent/voice/stt';
  (stream as unknown as { destroy: () => void }).destroy = () => {};
  return stream;
}

let home: string;

/**
 * Save and restore the three env vars this file touches INDIVIDUALLY.
 *
 * Not `process.env = {...saved}`: assigning a fresh object to `process.env` swaps out the
 * live binding, after which `process.env.HOME = x` writes to a plain JS object and the real
 * process environment never changes. `os.homedir()` reads the REAL environment, so every
 * later test in the file silently resolved the developer's own home instead of the temp one
 * — and, because a real home has no voice.json, they all failed as "no key" while passing
 * in isolation. Found the hard way; left written down so it is not re-introduced.
 */
const TOUCHED = [
  'HOME', 'OPENROUTER_API_KEY', 'DREAMCONTEXT_DESKTOP', 'PATH',
  'DREAMCONTEXT_WHISPER_BIN', 'DREAMCONTEXT_WHISPER_MODEL',
] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  // The machine's real load must not decide a unit test: pressure is its own suite.
  setPressureReader(async () => ({ pressed: false, why: null }));
  saved = Object.fromEntries(TOUCHED.map((k) => [k, process.env[k]]));
  home = mkdtempSync(join(tmpdir(), 'dc-voice-'));
  process.env.HOME = home;
  delete process.env.OPENROUTER_API_KEY;
  process.env.DREAMCONTEXT_DESKTOP = '1';
  clearModelCache();
  sttGate.reset();
  ttsGate.reset();
  clearDirectCooldown();
  clearStickyFallback();
});

afterEach(() => {
  stopWhisperServer();
  setPressureReader(null);
  rmSync(home, { recursive: true, force: true });
  for (const k of TOUCHED) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ── the level the answer is spoken AT ────────────────────────────────────────────────────
//
// The owner, 2026-09-12: the mode ducked the machine's master volume and took its own voice
// down with it, so the answer could not be heard. The duck is off by default now, and this is
// the other half: the only point in the whole path where the answer can actually be made
// LOUDER is here, while the audio is still digital and still has its headroom. After this it
// is a WAV played through a master volume the app does not own.

/** `count` samples of a sine at `amp`, as the pcm16 the TTS path returns. */
function pcm16Tone(amp: number, count = 4800): Buffer {
  const buf = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 200 * i) / 24000) * amp * 32767), i * 2);
  }
  return buf;
}

/**
 * A chunk with a real CREST FACTOR: a quiet body and one transient `peak` tall.
 *
 * The body sits at a tenth of the peak, which is exactly the activity gate's own threshold —
 * so every sample counts towards the measured level and the chunk still reads as quiet. That
 * is the shape where the peak ceiling is the binding constraint rather than a formality.
 */
function crestChunk(body: number, peak: number, count = 4800): Buffer {
  const buf = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) {
    const v = i === Math.floor(count / 2) ? peak : (i % 2 === 0 ? body : -body);
    buf.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return buf;
}

function levelsOf(pcm: Buffer): { peak: number; rms: number } {
  const count = pcm.length / 2;
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v = pcm.readInt16LE(i * 2) / 32768;
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  return { peak, rms: Math.sqrt(sum / count) };
}

describe('normalizeSpeech', () => {
  it('lifts a quiet chunk towards the target level', () => {
    const before = levelsOf(pcm16Tone(0.05));
    const after = levelsOf(normalizeSpeech(pcm16Tone(0.05)));
    expect(before.rms).toBeLessThan(SPEECH_TARGET_RMS / 2);
    expect(after.rms).toBeGreaterThan(before.rms * 3);
  });

  it('never pushes a PEAKY chunk past the ceiling, however quiet its average is', () => {
    // The signal has to have a real crest factor for this to prove anything. A sine peaks at
    // only 1.41x its own RMS, so the target level alone never asks for more than the ceiling
    // allows and a test built on one passes whether the ceiling exists or not — which is
    // exactly what a mutation run showed the first version of this test doing.
    //
    // Speech is peaky. This fixture is: a quiet body with one transient ten times its
    // amplitude, where the level the target asks for (~3x) would land the transient at 1.19 —
    // over full scale, i.e. clipped.
    const peaky = crestChunk(0.04, 0.4);
    const after = levelsOf(normalizeSpeech(peaky));
    expect(after.peak).toBeLessThanOrEqual(SPEECH_PEAK_CEILING + 1e-3);
    // …and it was lifted as far as the ceiling allowed, not left alone.
    expect(after.peak).toBeGreaterThan(SPEECH_PEAK_CEILING - 0.02);
  });

  it('never lifts a chunk by more than the gain ceiling', () => {
    // Flat across the whole chunk, so past this the model's own breath and room tone come up
    // with the words.
    const amp = 0.01;
    expect(levelsOf(normalizeSpeech(pcm16Tone(amp))).peak)
      .toBeLessThanOrEqual(amp * MAX_SPEECH_GAIN + 1e-3);
  });

  it('returns SILENCE untouched — the same buffer, not a copy of zeroes', () => {
    const silence = Buffer.alloc(2048);
    expect(normalizeSpeech(silence)).toBe(silence);
    expect(normalizeSpeech(Buffer.alloc(0))).toHaveLength(0);
  });

  it('leaves NEAR-silence alone too, rather than amplifying the room by four', () => {
    // Digital zero is caught by the "nothing active" branch whichever way the floor is
    // written; this is the case the floor itself exists for. A chunk that is only the model's
    // own room tone would otherwise be lifted the full 4x and played as a hiss between two
    // sentences.
    const roomTone = Buffer.alloc(2048);
    for (let i = 0; i < 1024; i++) roomTone.writeInt16LE(i % 2 === 0 ? 32 : -32, i * 2);
    expect(normalizeSpeech(roomTone)).toBe(roomTone);
  });

  it('returns an already-loud chunk untouched, and does no work doing it', () => {
    // Turning a loud chunk DOWN would be solving a problem nobody has, and the identity
    // check is what keeps a normal answer from being rewritten sample by sample.
    const loud = pcm16Tone(0.88);
    expect(normalizeSpeech(loud)).toBe(loud);
  });

  it('measures the ACTIVE part, so a long tail of silence does not inflate the gain', () => {
    // Every chunk is one sentence with the model's own silence at each end. A plain RMS over
    // the whole buffer reads a short sentence with a long tail as "quiet" and shouts it —
    // which is audible as one sentence in a paragraph arriving louder than its neighbours.
    // The amplitude here is deliberately one the gain actually engages on: at a level that is
    // already above target, both readings collapse to "leave it alone" and the test proves
    // nothing either way.
    const speech = pcm16Tone(0.08, 2400);
    const padded = Buffer.concat([speech, Buffer.alloc(2400 * 2)]);
    const gainOf = (pcm: Buffer) => levelsOf(normalizeSpeech(pcm)).peak / levelsOf(pcm).peak;
    expect(gainOf(speech)).toBeGreaterThan(1.5);          // the gain really is engaged
    expect(gainOf(padded)).toBeCloseTo(gainOf(speech), 2);
  });
});

// ── the key store ────────────────────────────────────────────────────────────────────────

describe('the voice key store', () => {
  it('writes voice.json at mode 0600 — the same secrecy class as a Claude account', () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-secret' }, home);
    const mode = statSync(voiceConfigPath(home)).mode & 0o777;
    if (process.platform !== 'win32') expect(mode).toBe(0o600); // Windows has no POSIX mode bits
  });

  it('leaves an absent file as an EMPTY config rather than throwing', () => {
    expect(readVoiceConfig(home)).toEqual({});
    expect(voiceApiKey(home)).toBeNull();
  });

  it('treats a CORRUPT file as "no key" instead of breaking the app', () => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(voiceConfigPath(home), '{ not json');
    expect(readVoiceConfig(home)).toEqual({});
    expect(voiceStatus(home).key).toBe(false);
  });

  it('merges a patch instead of replacing — saving the voice cannot blank the key', () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-secret' }, home);
    writeVoiceConfig({ voice: 'ash' }, home);
    expect(readVoiceConfig(home)).toEqual({ openRouterKey: 'sk-or-secret', voice: 'ash' });
  });

  it('clears a field with null — how Settings removes the key without a second verb', () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-secret' }, home);
    writeVoiceConfig({ openRouterKey: null }, home);
    expect(voiceApiKey(home)).toBeNull();
  });

  it('NEVER reports the key itself — voiceStatus carries a boolean (AC13)', () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-secret' }, home);
    const status = voiceStatus(home);
    expect(status.key).toBe(true);
    expect(JSON.stringify(status)).not.toContain('sk-or-secret');
    expect(status.voice).toBe(DEFAULT_VOICE);
    expect(status.sttLanguage).toBe('auto');
  });

  it('reads NO OpenAI key, ever — the owner\'s explicit instruction', () => {
    const src = readFileSync('src/lib/voice/config.ts', 'utf-8')
      + readFileSync('src/lib/voice/openrouter.ts', 'utf-8')
      + readFileSync('src/server/routes/agent-voice.ts', 'utf-8');
    expect(src).not.toMatch(/OPENAI_API_KEY|api\.openai\.com/);
  });
});

// ── model resolution (AC3b) ──────────────────────────────────────────────────────────────

function catalogue(ids: string[]) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ data: ids.map((id) => ({ id })) }),
    text: async () => '',
  })) as unknown as typeof globalThis.fetch;
}

describe('model resolution', () => {
  it('resolves an id from the live catalogue, never a hardcoded one', async () => {
    const r = await resolveModel('speech', {
      key: 'k', fetchImpl: catalogue(['openai/gpt-audio-mini', 'x/y']),
    });
    expect(r).toEqual({ ok: true, id: 'openai/gpt-audio-mini' });
  });

  it('matches a VERSION-SUFFIXED id, so a date bump needs no code change', async () => {
    const r = await resolveModel('speech', {
      key: 'k', fetchImpl: catalogue(['openai/gpt-audio-mini-2026-11-01']),
    });
    expect(r).toEqual({ ok: true, id: 'openai/gpt-audio-mini-2026-11-01' });
  });

  it('A RENAME IS A CLEAR CONFIGURATION ERROR, not a silent 404 on first press (AC3b)', async () => {
    const r = await resolveModel('speech', {
      key: 'k', fetchImpl: catalogue(['some/entirely-different-model']),
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.reason).toBe('no_match');
    // It must NAME what it looked for, or the owner has nothing to act on.
    for (const pref of MODEL_PREFERENCES.speech) expect(r.detail).toContain(pref);
  });

  it('says "no key" without touching the network', async () => {
    const fetchImpl = catalogue([]);
    const r = await resolveModel('speech', { key: null, fetchImpl });
    expect(r).toEqual({ ok: false, reason: 'no_key', detail: expect.stringContaining('No OpenRouter key') });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('memoises, so a resolution is not a network round trip per push-to-talk', async () => {
    const fetchImpl = catalogue(['openai/gpt-audio-mini']);
    await resolveModel('speech', { key: 'k', fetchImpl });
    await resolveModel('speech', { key: 'k', fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does NOT forward an upstream error body when the catalogue rejects (AC13)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => ({
      ok: false, status: 401, json: async () => ({}),
      text: async () => 'invalid key sk-or-leaked-value',
    })) as unknown as typeof globalThis.fetch;
    const r = await resolveModel('speech', { key: 'sk-or-leaked-value', fetchImpl });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.detail).not.toContain('sk-or-leaked-value');
    expect(r.detail).not.toContain('invalid key');
    // Logged server-side, but with the key redacted out of the body.
    const logged = spy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('upstream 401');
    expect(logged).not.toContain('sk-or-leaked-value');
  });
});

describe('redactKey', () => {
  it('removes the configured key AND anything key-shaped', () => {
    const out = redactKey('used sk-or-aaaaaaaaaaaa and sk-or-bbbbbbbbbbbb', 'sk-or-aaaaaaaaaaaa');
    expect(out).not.toContain('sk-or-aaaaaaaaaaaa');
    expect(out).not.toContain('sk-or-bbbbbbbbbbbb');
  });
});

// ── the caps (AC12) ──────────────────────────────────────────────────────────────────────

describe('the server-side caps', () => {
  it('refuses past the concurrency limit and recovers on release', () => {
    const gate = new VoiceGate({ concurrency: 2, perWindow: 100, windowMs: 1000 });
    expect(gate.acquire()).toBe('ok');
    expect(gate.acquire()).toBe('ok');
    expect(gate.acquire()).toBe('busy');
    gate.release();
    expect(gate.acquire()).toBe('ok');
  });

  it('refuses past the per-window limit, and forgets once the window rolls', () => {
    const gate = new VoiceGate({ concurrency: 10, perWindow: 2, windowMs: 1000 });
    expect(gate.acquire(0)).toBe('ok');
    gate.release();
    expect(gate.acquire(10)).toBe('ok');
    gate.release();
    expect(gate.acquire(20)).toBe('rate');
    expect(gate.acquire(1500)).toBe('ok');
  });

  it('pins the documented ceilings', () => {
    expect(MAX_STT_BYTES).toBe(25 * 1024 * 1024);
    expect(MAX_TTS_CHARS).toBe(2000);
  });
});

// ── the routes ───────────────────────────────────────────────────────────────────────────

/** A WAV body of `n` sample bytes — the only container the audio API accepts. */
function wavBody(n = 64): Buffer {
  const pcm = Buffer.alloc(n);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(n, 40);
  return Buffer.concat([h, pcm]);
}

/** A believable whisper install in a temp dir, for the local-path tests. */
function whisperStub(): { bin: string; model: string } {
  const bin = join(home, 'whisper-server');
  const model = join(home, 'ggml-large-v3-turbo.bin');
  writeFileSync(bin, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });  // a server that stays up
  writeFileSync(model, Buffer.alloc(2_000_000));
  return { bin, model };
}

/** The catalogue answer — only the CORRECTION pass resolves against it now; the audio ids
 *  are deliberately not resolved (see `AUDIO_MODELS`). */
const MODELS_OK = {
  ok: true, status: 200, text: async () => '',
  json: async () => ({ data: [{ id: 'openai/gpt-audio-mini' }] }),
};

/** An upstream SSE response carrying `frames`, exactly as the streaming API delivers them. */
function sseResponse(frames: unknown[], status = 200) {
  const body = `${frames.map((f) => `data: ${JSON.stringify(f)}`).join('\n\n')}\n\ndata: [DONE]\n\n`;
  return {
    ok: status < 400,
    status,
    text: async () => body,
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        // Split across chunks on purpose: an SSE line arriving in two pieces is the normal
        // case, and a parser that only works on whole lines passes a single-chunk test.
        const bytes = new TextEncoder().encode(body);
        controller.enqueue(bytes.slice(0, 7));
        controller.enqueue(bytes.slice(7));
        controller.close();
      },
    }),
  };
}

/** One audio delta carrying `bytes` of pcm16. */
const audioFrame = (bytes: number[]) => ({
  choices: [{ delta: { audio: { data: Buffer.from(bytes).toString('base64') } } }],
});

describe('POST /api/agent/voice/stt — dictation is LOCAL and never calls an API', () => {
  it('403s outside the desktop app (AC15\'s server half)', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '0';
    const r = makeRes();
    await handleVoiceStt(makeReq('x'), r.res, {}, home);
    expect(r.status()).toBe(403);
    expect(r.body().error).toBe('desktop_only');
  });

  it('refuses a DIRECT POST once the cap is taken — 429 stt_busy (AC12)', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    expect(sttGate.acquire()).toBe('ok');
    expect(sttGate.acquire()).toBe('ok');
    const r = makeRes();
    await handleVoiceStt(makeReq('x'), r.res, {}, home);
    expect(r.status()).toBe(429);
    expect(r.body().error).toBe('stt_busy');
  });

  it('refuses a take that is not a WAV, on the MAGIC BYTES rather than the header', async () => {
    // The upstream format enum is `wav` or `mp3` and nothing else, so a webm take is a 400
    // from a provider several seconds after the button was released. Caught here instead, and
    // caught on the bytes: what matters is the audio, not what somebody labelled it.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    vi.stubGlobal('fetch', (vi.fn(async () => MODELS_OK)) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceStt(makeReq(Buffer.from('not a wav'), { 'content-type': 'audio/wav' }), r.res, {}, home);
    expect(r.status()).toBe(400);
    expect(r.body().error).toBe('stt_unconfigured');
    expect(isWav(wavBody())).toBe(true);
    expect(isWav(Buffer.from('RIFFxxxxAVI '))).toBe(false);
  });

  it('answers from the local engine without ever reaching an API — even with a key set', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    const upstream = vi.fn(async () => MODELS_OK);
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      const url = String(u);
      if (url.includes('127.0.0.1')) {
        // the readiness probe, then the inference
        if (url.endsWith('/inference')) {
          return { ok: true, status: 200, json: async () => ({ text: ' merhaba ', language: 'turkish' }) };
        }
        return { ok: true, status: 404, json: async () => ({}) };
      }
      return upstream();
    })) as unknown as typeof globalThis.fetch);
    process.env.DREAMCONTEXT_WHISPER_BIN = whisperStub().bin;
    process.env.DREAMCONTEXT_WHISPER_MODEL = whisperStub().model;

    const r = makeRes();
    await handleVoiceStt(makeReq(wavBody(), { 'content-type': 'audio/wav' }), r.res, {}, home);
    expect(r.status()).toBe(200);
    expect(r.body().text).toBe('merhaba');
    expect(String(r.body().engine)).toMatch(/^local:/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('an installed whisper that does not answer is a RETRYABLE failure (503 stt_failed), not "not installed"', async () => {
    // Owner, 2026-10-04: "if transcription fails let's try 2 times before saying that it failed".
    // `stt_unconfigured` makes the composer give up for good, so it must mean only "not installed".
    writeVoiceConfig({}, home);
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      const url = String(u);
      if (url.endsWith('/inference')) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 404, json: async () => ({}) };
    })) as unknown as typeof globalThis.fetch);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.DREAMCONTEXT_WHISPER_BIN = whisperStub().bin;
    process.env.DREAMCONTEXT_WHISPER_MODEL = whisperStub().model;
    const r = makeRes();
    await handleVoiceStt(makeReq(wavBody(), { 'content-type': 'audio/wav' }), r.res, {}, home);
    expect(r.status()).toBe(503);
    expect(r.body().error).toBe('stt_failed');
  });

  it('a voice.json that still says `cloud` (and a Groq key) is ignored — nothing leaves the machine', async () => {
    // Owner, 2026-09-27: "dikte sadece yerel olsun". The old fields may sit on disk; they mean nothing.
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(voiceConfigPath(home), JSON.stringify({ openRouterKey: 'sk-or-x', groqKey: 'gsk_x', sttEngine: 'cloud' }));
    process.env.DREAMCONTEXT_WHISPER_BIN = '/nonexistent/whisper-server';
    const upstream = vi.fn(async () => MODELS_OK);
    vi.stubGlobal('fetch', upstream as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceStt(makeReq(wavBody(), { 'content-type': 'audio/wav' }), r.res, {}, home);
    expect(r.status()).toBe(400);
    expect(r.body().error).toBe('stt_unconfigured');
    // Not set up: the owner is sent to the choice, not to a silent cloud call.
    expect(r.body().message).toMatch(/Settings → Voice/);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('POST /api/agent/voice/tts', () => {
  it('403s outside the desktop app', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '0';
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'hi' })), r.res, {}, home);
    expect(r.status()).toBe(403);
  });

  it('refuses an over-long chunk from a direct POST (AC12)', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'a'.repeat(MAX_TTS_CHARS + 1) })), r.res, {}, home);
    expect(r.status()).toBe(413);
    expect(r.body().error).toBe('tts_busy');
  });

  it('with no key says the mode still works as text (AC14)', async () => {
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'hi' })), r.res, {}, home);
    expect(r.body().error).toBe('tts_unconfigured');
    expect(r.body().message).toMatch(/text/i);
  });

  it('streams pcm16 and returns a playable WAV, carrying the verbatim persona', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    let sent: {
      model?: string; stream?: boolean; modalities?: string[];
      audio?: { voice?: string; format?: string };
      messages?: Array<{ role: string; content: string }>;
    } | undefined;
    vi.stubGlobal('fetch', (vi.fn(async (u: string, init?: { body?: unknown }) => {
      if (String(u).endsWith('/models')) return MODELS_OK;
      sent = JSON.parse(String(init?.body));
      return sseResponse([
        // A transcript delta with no bytes — the words the model says it is speaking. They
        // must MATCH the line, or the chunk is refused (see the verbatim tests below).
        { choices: [{ delta: { audio: { transcript: 'bak, ekrana koyuyorum' } } }] },
        audioFrame([1, 2, 3, 4]),
        audioFrame([5, 6]),
      ]);
    })) as unknown as typeof globalThis.fetch);

    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'bak, ekrana koyuyorum' })), r.res, {}, home);
    expect(r.status()).toBe(200);
    expect(r.header('Content-Type')).toBe('audio/wav');
    // STREAMING is not a preference: the API refuses audio output without it, and refuses
    // mp3 with it. So the header goes back on here.
    expect(sent!.stream).toBe(true);
    expect(sent!.modalities).toEqual(['text', 'audio']);
    expect(sent!.audio!.format).toBe('pcm16');
    expect(sent!.audio!.voice).toBe(DEFAULT_VOICE);
    expect(sent!.model).toBe('openai/gpt-audio-mini');
    // The persona is what makes a CHAT model a TTS engine: without the verbatim rule it
    // answers the sentence instead of reading it.
    expect(sent!.messages![0]).toEqual({ role: 'system', content: JARVIS_INSTRUCTIONS });
    expect(JARVIS_INSTRUCTIONS).toMatch(/VERBATIM/);
    // The few-shot rides between the persona and the line: the wording alone still let short
    // lines be answered, and these two turns are what closed them.
    expect(sent!.messages!.slice(1, 5)).toEqual(JARVIS_FEWSHOT.map((m) => ({ ...m })));
    expect(sent!.messages![5].content).toContain('ekrana koyuyorum');

    const out = r.raw()!;
    expect(out.toString('ascii', 0, 4)).toBe('RIFF');
    expect(out.toString('ascii', 8, 12)).toBe('WAVE');
    expect(out.readUInt32LE(24)).toBe(24000);           // the rate the stream is generated at
    expect(out.length).toBe(44 + 6);                    // header + both audio deltas
  });

  // ── The model answering the line instead of reading it ──────────────────────────────
  //
  // Measured on the owner's key, this is the mode's loudest failure and it is NOT rare: with
  // the old prompt, 5 of 7 conversational lines came back as a fresh answer, so the voice held
  // one conversation while the transcript showed another. The prompt made it rare; these two
  // tests are what make it harmless, because the residue is stochastic.

  it('retries once when the spoken words are not the line — the failure is stochastic', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    let calls = 0;
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      if (String(u).endsWith('/models')) return MODELS_OK;
      calls += 1;
      // First attempt: an ANSWER, measured verbatim from the live model.
      if (calls === 1) {
        return sseResponse([
          { choices: [{ delta: { audio: {
            transcript: 'Anladım. Şu anda sesim net bir şekilde geliyor mu? Bu konuda bana daha fazla bilgi verebilir misin?',
          } } }] },
          audioFrame([9, 9, 9, 9]),
        ]);
      }
      // Second: the same line, read.
      return sseResponse([
        { choices: [{ delta: { audio: { transcript: 'Evet, duyuyorum. Net geliyor.' } } }] },
        audioFrame([1, 2, 3, 4]),
      ]);
    })) as unknown as typeof globalThis.fetch);

    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Evet, duyuyorum. Net geliyor.' })), r.res, {}, home);
    expect(r.status()).toBe(200);
    expect(calls).toBe(2);
    // The RETRY's audio is what goes back, not the answer's — checked by SHAPE rather than by
    // literal bytes, because everything leaving this route is levelled by `normalizeSpeech`
    // now (the answer's frame is a constant; the retry's is a ramp, and one flat gain cannot
    // turn one into the other).
    const pcm = r.raw()!.subarray(44);
    const samples = [pcm.readInt16LE(0), pcm.readInt16LE(2)];
    expect(samples[0]).toBeGreaterThan(0);
    expect(samples[1] / samples[0]).toBeCloseTo(1027 / 513, 2);
  });

  it('hands a line the chat model will not read to a REAL tts, instead of dropping it', async () => {
    // Both attempts came back as an answer rather than a reading. The old behaviour was to
    // drop the sentence — a hole in the speech the owner can only find by reading the screen.
    // `google/gemini-3.1-flash-tts-preview` cannot make this mistake: it has no conversation
    // to have. It is the fallback and not the default because it is 2.4x slower.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    let chatCalls = 0;
    let speechModel = '';
    vi.stubGlobal('fetch', (vi.fn(async (u: string, init?: { body?: unknown }) => {
      const url = String(u);
      if (url.endsWith('/models')) return MODELS_OK;
      if (url.endsWith('/audio/speech')) {
        speechModel = JSON.parse(String(init?.body)).model;
        return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
      }
      chatCalls += 1;
      return sseResponse([
        { choices: [{ delta: { audio: {
          transcript: 'Tabii, şimdi o zaman bir konu seçebiliriz. Seni daha çok hangi ilgi alanı çekiyor?',
        } } }] },
        audioFrame([7, 7, 7, 7]),
      ]);
    })) as unknown as typeof globalThis.fetch);

    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Söyle, hangi konuya girelim.' })), r.res, {}, home);
    expect(chatCalls).toBe(2);                       // tried, retried, then handed it over
    expect(speechModel).toBe('google/gemini-3.1-flash-tts-preview');
    expect(r.status()).toBe(200);
    expect(r.raw()!.toString('ascii', 0, 4)).toBe('RIFF');
  });

  it('speaks unverified audio rather than muting the mode, when no transcript arrives', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      if (String(u).endsWith('/models')) return MODELS_OK;
      // Bytes, no `transcript` field anywhere — a provider that stops sending it must not
      // turn the check into a second way for the right words to go missing.
      return sseResponse([audioFrame([1, 2, 3, 4])]);
    })) as unknown as typeof globalThis.fetch);

    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Bir şey söyle.' })), r.res, {}, home);
    expect(r.status()).toBe(200);
  });

  it('204s when the model answered in words only — the queue skips and walks on', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      if (String(u).endsWith('/models')) return MODELS_OK;
      return sseResponse([{ choices: [{ delta: { content: 'I would rather not.' } }] }]);
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'one chunk' })), r.res, {}, home);
    expect(r.status()).toBe(204);
    expect(ttsGate.state.inFlight).toBe(0);
  });

  it('treats an error INSIDE the stream as a failure, though the status line said 200', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-secret-value', ttsModel: 'legacy' }, home);
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      if (String(u).endsWith('/models')) return MODELS_OK;
      return sseResponse([{ error: { message: 'rate limited, key sk-or-secret-value' } }]);
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'one chunk' })), r.res, {}, home);
    expect(r.body().error).toBe('tts_failed');
    expect(r.raw()!.toString()).not.toContain('sk-or-secret-value');
    expect(ttsGate.state.inFlight).toBe(0);
  });

  it('a failed chunk answers tts_failed and releases the gate — the queue skips and walks on (AC10)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x', ttsModel: 'legacy' }, home);
    vi.stubGlobal('fetch', (vi.fn(async (u: string) => {
      if (String(u).endsWith('/models')) return MODELS_OK;
      return { ok: false, status: 429, json: async () => ({}), text: async () => 'rate limited upstream' };
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'one chunk' })), r.res, {}, home);
    expect(r.body().error).toBe('tts_failed');
    expect(r.raw()!.toString()).not.toContain('rate limited upstream');
    expect(ttsGate.state.inFlight).toBe(0);
  });
});

// ── the default chain since 2026-12-12: free Fish S3 Pro, then MAI Voice 2.1 Flash ──────────

/** A `/audio/speech` answer: `samples` of pcm16 at `rate`, with the rate in its Content-Type. */
function speechResponse(samples: number, rate: number) {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin(i / 7) * 8000), i * 2);
  return {
    ok: true, status: 200, text: async () => '',
    headers: new Headers({ 'content-type': `audio/pcm;rate=${rate};channels=1` }),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
  };
}

describe('POST /api/agent/voice/tts — the direct chain', () => {
  it('one answer changes speaker at most once: after a fallback the next sentences start at MAI, never back to Fish', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x' }, home);
    const asked: string[] = [];
    let call = 0;
    vi.stubGlobal('fetch', (vi.fn(async (_u: string, init?: { body?: unknown }) => {
      const b = JSON.parse(String(init?.body));
      asked.push(b.model);
      // Fish refuses only the first sentence, with a 400 (which cools nothing).
      if (b.model === 'fish-audio/s3-pro:free' && call++ === 0) return { ok: false, status: 400, text: async () => 'bad line' };
      return speechResponse(24_000, 24_000);
    })) as unknown as typeof globalThis.fetch);
    for (const text of ['Birinci cümle.', 'İkinci cümle.', 'Üçüncü cümle.']) {
      const r = makeRes();
      await handleVoiceTts(makeReq(JSON.stringify({ text })), r.res, {}, home);
      expect(r.header('X-TTS-Model')).toBe('microsoft/mai-voice-2.1-flash');
    }
    expect(asked).toEqual(['fish-audio/s3-pro:free', 'microsoft/mai-voice-2.1-flash', 'microsoft/mai-voice-2.1-flash', 'microsoft/mai-voice-2.1-flash']);
    // After the quiet window the chain starts from the top again.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31_000);
      const r = makeRes();
      await handleVoiceTts(makeReq(JSON.stringify({ text: 'Yeni cevap.' })), r.res, {}, home);
      expect(r.header('X-TTS-Model')).toBe('fish-audio/s3-pro:free');
    } finally {
      vi.useRealTimers();
    }
  });

  it('speaks with the free Fish model first: its pinned male voice, versions in words, 44.1 kHz brought to 24 kHz', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x' }, home);
    const bodies: Array<Record<string, unknown>> = [];
    const urls: string[] = [];
    vi.stubGlobal('fetch', (vi.fn(async (u: string, init?: { body?: unknown }) => {
      urls.push(String(u));
      bodies.push(JSON.parse(String(init?.body)));
      return speechResponse(44_100, 44_100); // one second
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Build 0.33.0 hazır.' })), r.res, {}, home);
    expect(r.status()).toBe(200);
    expect(r.header('X-TTS-Model')).toBe('fish-audio/s3-pro:free');
    // No catalogue round trip, no chat call: one request, straight to the speech endpoint.
    expect(urls).toEqual([expect.stringMatching(/\/audio\/speech$/)]);
    expect(bodies[0]).toMatchObject({ model: 'fish-audio/s3-pro:free', response_format: 'pcm' });
    expect(bodies[0]!.voice).toBe(FISH_MALE_VOICE);
    expect(bodies[0]!.input).toBe('Build sıfır nokta otuz üç nokta sıfır hazır.');
    const wav = r.raw()!;
    expect(wav.readUInt32LE(24)).toBe(24_000);
    // One second of 44.1 kHz audio is still about one second (tail trim aside), not 1.8 s.
    const seconds = (wav.length - 44) / 2 / 24_000;
    expect(seconds).toBeGreaterThan(0.2);
    expect(seconds).toBeLessThanOrEqual(1.0);
    const status = makeRes();
    await handleVoiceStatus(makeReq(), status.res);
    expect(status.body()).toMatchObject({ ttsModel: 'auto', ttsLastModel: 'fish-audio/s3-pro:free' });
  });

  it('a refused free model hands the SAME chunk to MAI, with its one voice and the line as written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-secret-value' }, home);
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', (vi.fn(async (_u: string, init?: { body?: unknown }) => {
      const b = JSON.parse(String(init?.body));
      bodies.push(b);
      if (b.model === 'fish-audio/s3-pro:free') return { ok: false, status: 429, text: async () => 'free tier limit sk-or-secret-value' };
      return speechResponse(24_000, 24_000);
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Sürüm 0.33.0 yayında.' })), r.res, {}, home);
    expect(r.status()).toBe(200);
    expect(r.header('X-TTS-Model')).toBe('microsoft/mai-voice-2.1-flash');
    expect(bodies.map((b) => b.model)).toEqual(['fish-audio/s3-pro:free', 'microsoft/mai-voice-2.1-flash']);
    expect(bodies[1]).toMatchObject({ voice: 'tr-TR-Grant:MAI-Voice-2.1-Flash', input: 'Sürüm 0.33.0 yayında.' });
    expect(r.raw()!.toString('latin1')).not.toContain('sk-or-secret-value');
  });

  it('a refused free model is skipped by the NEXT chunks too (no refused round trip, no voice switching)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x' }, home);
    const models: string[] = [];
    vi.stubGlobal('fetch', (vi.fn(async (_u: string, init?: { body?: unknown }) => {
      const m = JSON.parse(String(init?.body)).model;
      models.push(m);
      if (m === 'fish-audio/s3-pro:free') return { ok: false, status: 429, headers: new Headers({ 'retry-after': '30' }), text: async () => 'limit' };
      return speechResponse(24_000, 24_000);
    })) as unknown as typeof globalThis.fetch);
    for (const text of ['Birinci cümle.', 'İkinci cümle.', 'Üçüncü cümle.']) {
      const r = makeRes();
      await handleVoiceTts(makeReq(JSON.stringify({ text })), r.res, {}, home);
      expect(r.header('X-TTS-Model')).toBe('microsoft/mai-voice-2.1-flash');
    }
    expect(models).toEqual(['fish-audio/s3-pro:free', 'microsoft/mai-voice-2.1-flash', 'microsoft/mai-voice-2.1-flash', 'microsoft/mai-voice-2.1-flash']);
  });

  it('a 200 that is not audio is a failure, never played as noise', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x' }, home);
    vi.stubGlobal('fetch', (vi.fn(async (_u: string, init?: { body?: unknown }) => {
      if (JSON.parse(String(init?.body)).model === 'fish-audio/s3-pro:free') {
        return { ok: true, status: 200, text: async () => '', headers: new Headers({ 'content-type': 'application/json' }), arrayBuffer: async () => new TextEncoder().encode('{"note":"queued"}').buffer };
      }
      return speechResponse(24_000, 24_000);
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Bir cümle.' })), r.res, {}, home);
    expect(r.header('X-TTS-Model')).toBe('microsoft/mai-voice-2.1-flash');
  });

  it('when every direct model fails, the chat chain still speaks: never silent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeVoiceConfig({ openRouterKey: 'sk-or-x' }, home);
    const seen: string[] = [];
    vi.stubGlobal('fetch', (vi.fn(async (u: string, init?: { body?: unknown }) => {
      const url = String(u);
      if (url.endsWith('/models')) { seen.push('models'); return MODELS_OK; }
      if (url.endsWith('/audio/speech')) {
        seen.push(JSON.parse(String(init?.body)).model);
        return { ok: false, status: 404, text: async () => 'gone' };
      }
      seen.push('chat');
      return sseResponse([{ choices: [{ delta: { audio: { transcript: 'Bir şey söyle.' } } }] }, audioFrame([1, 2, 3, 4])]);
    })) as unknown as typeof globalThis.fetch);
    const r = makeRes();
    await handleVoiceTts(makeReq(JSON.stringify({ text: 'Bir şey söyle.' })), r.res, {}, home);
    expect(r.status()).toBe(200);
    expect(seen).toEqual(['fish-audio/s3-pro:free', 'microsoft/mai-voice-2.1-flash', 'models', 'chat']);
    expect(r.header('X-TTS-Model')).toBe('openai/gpt-audio-mini');
  });

  it('ttsModel picks a model first, `legacy` keeps the chat path only, junk is refused', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-x' }, home);
    const put = async (v: unknown) => { const r = makeRes(); await handleVoiceConfigPut(makeReq(JSON.stringify({ ttsModel: v })), r.res); return r; };
    expect((await put('microsoft/mai-voice-2.1-flash')).body().ttsModel).toBe('microsoft/mai-voice-2.1-flash');
    expect((await put('legacy')).body().ttsModel).toBe('legacy');
    const bad = await put('rm -rf /');
    expect(bad.status()).toBe(400);
    expect(bad.body().error).toBe('bad_tts_model');
    expect((await put('auto')).body().ttsModel).toBe('auto');
    expect(readVoiceConfig(home).ttsModel).toBeUndefined();
  });
});

describe('PUT /api/agent/voice/config', () => {
  it('stores a chord canonically and reports it back', async () => {
    const r = makeRes();
    await handleVoiceConfigPut(makeReq(JSON.stringify({ pushToTalk: 'Shift+Alt+KeyJ' })), r.res);
    expect(r.status()).toBe(200);
    expect(r.body().pushToTalk).toBe('Alt+Shift+KeyJ');
  });

  it('REFUSES a chord the composer could not match, rather than storing it', async () => {
    // The one field where refusing beats clamping: a rate out of range still plays, but a
    // binding with no modifier would be swallowed app-wide and never reach the mic. Settings
    // is the only place the owner can be told.
    const r = makeRes();
    await handleVoiceConfigPut(makeReq(JSON.stringify({ pushToTalk: 'KeyJ' })), r.res);
    expect(r.status()).toBe(400);
    expect(r.body().error).toBe('bad_hotkey');
    const after = makeRes();
    await handleVoiceStatus(makeReq(), after.res);
    expect(after.body().pushToTalk).toBe('Alt+Space');
  });

  it('null resets the chord to the default', async () => {
    await handleVoiceConfigPut(makeReq(JSON.stringify({ pushToTalk: 'Control+F9' })), makeRes().res);
    const r = makeRes();
    await handleVoiceConfigPut(makeReq(JSON.stringify({ pushToTalk: null })), r.res);
    expect(r.body().pushToTalk).toBe('Alt+Space');
  });

  it('clamps the speaking rate and carries the speech toggle', async () => {
    const r = makeRes();
    await handleVoiceConfigPut(makeReq(JSON.stringify({ speechRate: 12, speech: false })), r.res);
    expect(r.body().speechRate).toBe(1.75);
    expect(r.body().speech).toBe(false);
  });

  it('a patch that names one field leaves the key alone', async () => {
    writeVoiceConfig({ openRouterKey: 'sk-or-secret-value', ttsModel: 'legacy' }, home);
    const r = makeRes();
    await handleVoiceConfigPut(makeReq(JSON.stringify({ speechRate: 1.15 })), r.res);
    expect(r.body().key).toBe(true);
    expect(r.raw()!.toString()).not.toContain('sk-or-secret-value');
  });
});

// ── posture, read off the server's own wiring ────────────────────────────────────────────

describe('route posture', () => {
  const index = readFileSync('src/server/index.ts', 'utf-8');

  it('registers all four routes', () => {
    expect(index).toContain("router.post('/api/agent/voice/stt', handleVoiceStt)");
    expect(index).toContain("router.post('/api/agent/voice/tts', handleVoiceTts)");
    expect(index).toContain("router.get('/api/agent/voice/status', handleVoiceStatus)");
    expect(index).toContain("router.put('/api/agent/voice/config', handleVoiceConfigPut)");
  });

  it('classifies STT as vault-SCOPED and TTS as vault-AGNOSTIC — explicitly, not by accident', () => {
    const list = index.match(/const VAULT_AGNOSTIC_PREFIXES = \[[^\]]*\]/)![0];
    // STT reads the vault's brain for the lexicon, so it must NOT be agnostic.
    expect(list).not.toContain('/api/agent/voice/stt');
    expect(list).toContain('/api/agent/voice/tts');
    expect(list).toContain('/api/agent/voice/status');
    expect(list).toContain('/api/agent/voice/config');
    // And the prefix match must not swallow /stt via a shorter entry.
    expect(list).not.toMatch(/'\/api\/agent\/voice'/);
  });
});
